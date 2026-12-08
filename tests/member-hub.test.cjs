'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Client, Message, ChannelType, Collection, ComponentType, MessageFlags, MessageFlagsBitField, PermissionsBitField,
  PermissionFlagsBits: P, createComponentBuilder } = require('../bot/node_modules/discord.js');
const { HUB_IDS: IDS, ROLE_SPECS, SELECTABLE, buildMemberHub, buildRolePicker, buildMemberStatus,
  buildMemberProfile, buildServerGuide, buildIconGuide } = require('../bot/member-hub-content.cjs');
const { provisionMemberHub, handleMemberHubInteraction } = require('../bot/member-hub.cjs');
const { LEVELING_VERSION } = require('../bot/leveling.cjs');

const GUILD = '100000000000000001';
const CHANNEL = '200000000000000001';
const BOT = '300000000000000001';
const USER = '400000000000000001';
const OTHER = '400000000000000002';
const TIME = Date.parse('2026-12-07T21:40:00Z');
const clone = value => JSON.parse(JSON.stringify(value));
const statePath = env => path.join(env.dataDir, 'member-hub.json');
const readState = env => fs.readFile(statePath(env), 'utf8').then(JSON.parse);
const opts = env => ({ dataDir: env.dataDir, now: () => env.clock });
const run = env => provisionMemberHub(env.client, opts(env));
const handle = (env, interaction) => handleMemberHubInteraction(interaction, opts(env));
function components(payload) {
  const all = [];
  function walk(value) { const raw = value.toJSON?.() || value; all.push(raw); for (const child of raw.components || []) walk(child); if (raw.accessory) walk(raw.accessory); }
  for (const item of payload.components || []) walk(item);
  return all;
}
function content(payload) { return components(payload).filter(x => x.type === ComponentType.TextDisplay).map(x => x.content).join('\n'); }
function validateV2(payload) {
  assert.ok(Number(payload.flags) & MessageFlags.IsComponentsV2);
  assert.equal(payload.content, undefined);
  assert.equal(payload.embeds, undefined);
  assert.deepEqual(payload.allowedMentions.parse, []);
  for (const component of payload.components) createComponentBuilder(component).toJSON();
  const all = components(payload);
  assert.ok(!all.some(x => x.type === ComponentType.Container));
  assert.ok(all.length <= 40);
  assert.ok(all.filter(x => x.type === ComponentType.TextDisplay).reduce((sum, item) => sum + item.content.length, 0) <= 4000);
}

async function environment(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-member-hub-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const env = { dataDir, clock: TIME, sequence: 500000000000000000n, roleSequence: 600000000000000000n,
    creates: [], mutations: [], sends: 0, edits: 0, fetches: 0 };
  const guild = { id: GUILD, available: true, ownerId: '400000000000000099', emojis: { cache: new Collection() } };
  const roleStore = new Collection();
  env.addRole = (name, changes = {}) => {
    const role = { id: (++env.roleSequence).toString(), name, managed: false, permissions: new PermissionsBitField(),
      position: roleStore.size + 1, tags: {}, guild, ...changes };
    roleStore.set(role.id, role);
    return role;
  };
  const everyone = env.addRole('@everyone', { id: GUILD, position: 0 });
  const manual = env.addRole('Moderator', { permissions: new PermissionsBitField([P.ManageMessages]) });
  env.manual = manual;
  const me = { id: BOT, permissions: new PermissionsBitField([P.ManageRoles, P.ViewChannel, P.SendMessages, P.ReadMessageHistory]),
    roles: { highest: { comparePositionTo: role => 100 - role.position } } };
  env.me = me;
  env.roles = roleStore;
  const members = new Map([[USER, new Set([GUILD, manual.id])], [OTHER, new Set([GUILD])]]);
  env.members = members;
  guild.roles = {
    everyone, cache: roleStore,
    async fetch() { env.fetches++; await env.beforeFetch?.('roles'); if (env.rolesError) throw env.rolesError; return env.rolesResult ?? new Collection(roleStore); },
    async create(payload) {
      const state = await readState(env);
      const spec = ROLE_SPECS.find(x => x.name === payload.name);
      assert.ok(spec, 'Create only the eight explicit community roles.');
      assert.equal(state.attempted[spec.key], true, 'Persist role-create intent before Discord POST.');
      assert.equal(payload.permissions, 0n);
      assert.equal(payload.hoist, false);
      assert.equal(payload.mentionable, false);
      assert.deepEqual(payload.colors, { primaryColor: spec.color });
      env.creates.push(payload.name);
      if (env.rejectCreate) { const error = env.rejectCreate; env.rejectCreate = null; throw error; }
      const role = env.addRole(payload.name);
      if (env.loseCreate) { env.loseCreate = false; throw Object.assign(new Error('Lost POST response'), { code: 'ECONNRESET' }); }
      return role;
    },
    setPositions() { assert.fail('Never reorder unrelated hierarchy.'); }, edit() { assert.fail('Never edit unrelated roles.'); },
  };
  guild.members = {
    me,
    async fetchMe(options) { env.fetches++; assert.equal(options.force, true); return me; },
    async fetch(options) {
      env.fetches++;
      assert.equal(typeof options.user, 'string', 'Only single-member REST fetch; never a Guild Members list.');
      assert.equal(options.force, true);
      assert.equal(options.cache, false);
      await env.beforeFetch?.('member');
      if (env.memberError) throw env.memberError;
      const roles = members.get(options.user);
      if (!roles) throw Object.assign(new Error('Unknown member'), { code: 10007, status: 404 });
      const mutate = async (kind, roleId) => {
        const state = await readState(env);
        assert.ok(state.members[options.user]?.pending, 'Persist declarative user intent before any role change.');
        assert.ok(Object.values(state.roleIds).includes(roleId));
        assert.equal(typeof roleId, 'string', 'Singular idempotent PUT/DELETE only.');
        await env.beforeRoleMutation?.(kind, roleId, options.user);
        env.mutations.push({ kind, roleId, userId: options.user });
        if (env.rejectMutation === kind) { env.rejectMutation = null; throw Object.assign(new Error('Forbidden'), { status: 403, code: 50013 }); }
        if (kind === 'add') roles.add(roleId); else roles.delete(roleId);
        if (env.loseMutation === kind) { env.loseMutation = null; throw Object.assign(new Error('Lost role response'), { code: 'ECONNRESET' }); }
      };
      return { id: options.user, guild, user: { id: options.user, bot: false }, roles: {
        cache: new Collection([...roles].map(id => [id, roleStore.get(id)])), add: roleId => mutate('add', roleId), remove: roleId => mutate('remove', roleId),
        set() { assert.fail('Member role collections must never be replaced.'); },
      } };
    },
  };
  const messages = new Collection();
  const channel = { id: CHANNEL, guildId: GUILD, type: ChannelType.GuildText, flags: { bitfield: 0n }, viewable: true,
    permissionOverwrites: { cache: new Collection() },
    permissionsFor(subject) { return subject?.id === BOT ? me.permissions : new PermissionsBitField(env.private ? [] : [P.ViewChannel]); },
    messages: { cache: messages },
    async send(payload) {
      assert.equal(payload.enforceNonce, true); validateV2(payload); env.sends++;
      const result = env.addMessage(payload);
      if (env.loseSend) { env.loseSend = false; throw Object.assign(new Error('Lost message response'), { code: 'ECONNRESET' }); }
      return result;
    },
  };
  env.addMessage = payload => {
    const message = { id: (++env.sequence).toString(), author: { id: BOT }, components: clone(payload.components),
      async edit(next) { validateV2(next); env.edits++; message.components = clone(next.components); return message; } };
    messages.set(message.id, message); return message;
  };
  channel.messages.fetch = async query => {
    env.fetches++;
    await env.beforeMessageFetch?.(query);
    if (query.message) {
      if (!messages.has(query.message)) throw Object.assign(new Error('Unknown Message'), { code: 10008, status: 404 });
      return messages.get(query.message);
    }
    return new Collection([...messages].filter(([id]) => !query.before || BigInt(id) < BigInt(query.before))
      .sort(([a], [b]) => BigInt(a) > BigInt(b) ? -1 : 1).slice(0, query.limit));
  };
  const channels = new Collection([[CHANNEL, channel]]);
  guild.channels = { cache: channels, async fetch(id) { env.fetches++; await env.beforeFetch?.('channels'); return id ? channels.get(id) || null : new Collection(channels); } };
  env.channel = channel; env.guild = guild;
  env.client = { user: { id: BOT }, guilds: { cache: new Collection([[GUILD, guild]]) } };
  await fs.writeFile(path.join(dataDir, 'server-layout.json'), JSON.stringify({
    schema: 1, guildId: GUILD, categoryIds: {}, channelIds: { welcome: CHANNEL }, completedVersion: null,
  }));
  return env;
}
function interaction(env, customId, changes = {}) {
  const calls = [];
  const value = {
    id: (++env.sequence).toString(), customId, guildId: GUILD, channelId: CHANNEL, client: env.client,
    user: { id: USER, bot: false }, guild: env.guild, channel: env.channel, message: env.channel.messages.cache.first(),
    deferred: false, replied: false, calls, values: [],
    isButton: () => !customId.startsWith(IDS.select), isStringSelectMenu: () => customId.startsWith(IDS.select),
    async deferReply(payload) { assert.equal(this.deferred || this.replied, false); assert.equal(payload.flags, MessageFlags.Ephemeral); this.deferred = true; calls.push({ method: 'defer', payload }); await env.beforeAck?.(this); },
    async editReply(payload) {
      assert.equal(this.deferred, true); assert.equal(Number(payload.flags) & MessageFlags.Ephemeral, 0); validateV2(payload);
      calls.push({ method: 'edit', payload });
      const message = { id: (++env.sequence).toString(), author: { id: BOT }, components: clone(payload.components),
        webhookId: BOT, applicationId: BOT,
        flags: new MessageFlagsBitField(MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral) };
      this.replyMessage = message; return message;
    },
    ...changes,
  };
  return value;
}
async function picker(env, userId = USER) {
  const opened = interaction(env, IDS.roles, { user: { id: userId, bot: false } });
  await handle(env, opened);
  const menu = components(opened.calls.at(-1)?.payload || {}).find(x => x.type === ComponentType.StringSelect);
  assert.ok(menu, JSON.stringify(opened.calls));
  return { opened, customId: menu.custom_id, message: opened.replyMessage, menu };
}
async function select(env, values, userId = USER) {
  const form = await picker(env, userId);
  const submitted = interaction(env, form.customId, { user: { id: userId, bot: false }, message: form.message, values });
  await handle(env, submitted);
  return submitted;
}
function memberRecord(changes = {}) {
  return { selection: [], rulesReadAt: null, lastInteractionId: null, pending: null, retryAt: 0, failures: 0, ...changes };
}
async function seedProgress(env, xp, changes = {}) {
  const member = amount => ({ xp: amount, lastMessageId: null, lastAwardAt: 0, ownedRoleIds: [], roleAttempt: null,
    roleWork: false, nextRoleRetryAt: 0, roleFailures: 0 });
  const saved = { schema: 1, version: LEVELING_VERSION, guildId: GUILD, botId: BOT, activatedAt: TIME,
    commands: {}, members: { [USER]: { ...member(xp), ...changes }, [OTHER]: member(9999) } };
  await fs.writeFile(path.join(env.dataDir, 'leveling.json'), JSON.stringify(saved));
  return saved;
}

test('real SDK hub, role picker, guide and 25-icon gallery are flat V2 with bounded selectable roles', () => {
  for (const payload of [buildMemberHub(), buildRolePicker({ nonce: 'a'.repeat(24) }), buildMemberStatus('Ready'), buildServerGuide(), buildIconGuide()]) validateV2(payload);
  assert.equal(ROLE_SPECS.length, 8);
  assert.equal(SELECTABLE.length, 7);
  const picker = components(buildRolePicker({ nonce: 'a'.repeat(24), selected: ['updates', 'pc'] })).find(x => x.type === ComponentType.StringSelect);
  assert.equal(picker.min_values, 0);
  assert.equal(picker.max_values, 7);
  assert.deepEqual(picker.options.filter(x => x.default).map(x => x.value), ['updates', 'pc']);
  assert.equal(picker.options.some(x => x.value === 'member'), false);
  assert.match(content(buildMemberHub()), /no moderation powers or private-channel access/);
});

test('provisions exactly eight harmless roles and one saved-guild panel, then remains idempotent', async t => {
  const env = await environment(t);
  env.client.guilds.cache.set('100000000000000002', { id: '100000000000000002' });
  assert.equal((await run(env)).status, 'complete');
  const state = await readState(env);
  assert.equal(Object.keys(state.roleIds).length, 8);
  assert.deepEqual(new Set(env.creates), new Set(ROLE_SPECS.map(x => x.name)));
  assert.equal(env.sends, 1);
  assert.equal(env.mutations.length, 0);
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.creates.length, 8);
  assert.equal(env.sends, 1);
  assert.equal(env.edits, 0);
});

test('hub status stays pending while a saved preference waits for its retry deadline', async t => {
  const env = await environment(t); await run(env);
  const state = await readState(env);
  state.members[USER] = memberRecord({
    lastInteractionId: '800000000000000001', retryAt: env.clock + 60_000, failures: 1,
    pending: { kind: 'preferences', selection: ['pc'], interactionId: '800000000000000001', requestedAt: env.clock },
  });
  await fs.writeFile(statePath(env), JSON.stringify(state));
  const result = await run(env);
  assert.equal(result.status, 'pending');
  assert.equal(result.code, 'ROLE_CHANGE_PENDING');
  assert.equal(result.pendingRoles, 1);
  assert.equal(env.mutations.length, 0, 'Waiting on backoff must not cause another mutation.');
  const report = JSON.parse(await fs.readFile(path.join(env.dataDir, 'member-hub-status.json'), 'utf8'));
  assert.equal(report.pendingRoles, 1);
  assert.equal(JSON.stringify(report).includes(USER), false, 'Health metadata contains no member identities.');
});

test('hub reports the remaining pending work after its bounded retry batch then clears it on completion', async t => {
  const env = await environment(t); await run(env);
  const state = await readState(env);
  for (let index = 0; index < 6; index++) {
    const userId = (900000000000000001n + BigInt(index)).toString();
    const interactionId = (800000000000000001n + BigInt(index)).toString();
    env.members.set(userId, new Set([GUILD]));
    state.members[userId] = memberRecord({ lastInteractionId: interactionId,
      pending: { kind: 'preferences', selection: ['pc'], interactionId, requestedAt: env.clock } });
  }
  await fs.writeFile(statePath(env), JSON.stringify(state));
  const first = await run(env);
  assert.equal(env.mutations.length, 5, 'One provision pass retains the five-member retry bound.');
  assert.equal(first.status, 'pending');
  assert.equal(first.code, 'ROLE_CHANGE_PENDING');
  assert.equal(first.pendingRoles, 1);
  const second = await run(env);
  assert.equal(second.status, 'complete');
  assert.equal(second.code ?? null, null);
  assert.equal(second.pendingRoles, 0);
  assert.equal(env.mutations.length, 6);
});

test('reuses unique existing harmless roles without renaming, recoloring or rewriting the hierarchy', async t => {
  const env = await environment(t);
  const existing = ROLE_SPECS.map(spec => env.addRole(spec.name, { color: 0x123456, hoist: true, mentionable: true }));
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.creates.length, 0);
  const state = await readState(env);
  for (let i = 0; i < existing.length; i++) {
    assert.equal(state.roleIds[ROLE_SPECS[i].key], existing[i].id);
    assert.equal(existing[i].color, 0x123456);
    assert.equal(existing[i].hoist, true);
  }
});

test('missing permission, privileged/managed/duplicate roles, hierarchy and channel access conflicts block creation preflight', async t => {
  for (const kind of ['permission', 'privileged', 'managed', 'duplicate', 'hierarchy', 'tags', 'allow', 'deny']) {
    const env = await environment(t);
    const role = env.addRole(ROLE_SPECS[0].name);
    if (kind === 'permission') env.me.permissions.remove(P.ManageRoles);
    if (kind === 'privileged') role.permissions.add(P.Administrator);
    if (kind === 'managed') role.managed = true;
    if (kind === 'duplicate') env.addRole(role.name);
    if (kind === 'hierarchy') role.position = 101;
    if (kind === 'tags') role.tags = { botId: BOT };
    if (['allow', 'deny'].includes(kind)) env.channel.permissionOverwrites.cache.set(role.id, {
      id: role.id, allow: new PermissionsBitField(kind === 'allow' ? [P.ViewChannel] : []), deny: new PermissionsBitField(kind === 'deny' ? [P.SendMessages] : []),
    });
    const result = await run(env);
    assert.equal(result.status, 'pending', kind);
    if (['allow', 'deny'].includes(kind)) assert.equal(result.code, 'ROLE_ACCESS_CONFLICT');
    assert.equal(env.creates.length, 0, kind);
    assert.equal(env.mutations.length, 0, kind);
  }
});

test('lost role and panel creation responses reconcile before retry, with no duplicate roles or panels', async t => {
  const env = await environment(t);
  env.loseCreate = true;
  env.loseSend = true;
  assert.equal((await run(env)).status, 'pending');
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.creates.length, 8);
  assert.equal(env.sends, 1);
});

test('manual deletion or rename of saved role and deletion of saved panel do not trigger replacements', async t => {
  const env = await environment(t);
  await run(env);
  const state = await readState(env);
  const role = env.roles.get(state.roleIds.updates);
  role.name = 'Renamed by owner';
  assert.equal((await run(env)).code, 'ROLE_NAME_CONFLICT');
  role.name = 'Game Updates';
  env.roles.delete(role.id);
  assert.equal((await run(env)).code, 'SAVED_ROLE_UNAVAILABLE');
  assert.equal(env.creates.length, 8);
  env.channel.messages.cache.clear();
  assert.equal((await run(env)).status, 'pending');
  assert.equal(env.sends, 1);
});

test('role picker acknowledges privately before network access and uses actual current roles as defaults', async t => {
  const env = await environment(t);
  await run(env);
  const state = await readState(env);
  env.members.get(USER).add(state.roleIds.mobile);
  const opened = interaction(env, IDS.roles);
  env.beforeFetch = async () => assert.equal(opened.deferred, true);
  await handle(env, opened);
  assert.equal(opened.calls[0].method, 'defer');
  const menu = components(opened.calls.at(-1).payload).find(x => x.type === ComponentType.StringSelect);
  assert.deepEqual(menu.options.filter(x => x.default).map(x => x.value), ['mobile']);
  const form = JSON.parse(await fs.readFile(path.join(env.dataDir, 'member-hub', 'forms', USER + '.json'), 'utf8'));
  assert.equal(form.userId, USER);
  assert.equal(form.sourceMessageId, env.channel.messages.cache.first().id);
  assert.equal(form.expiresAt, TIME + 15 * 60_000);
});

test('self-service selection changes only allowlisted roles and preserves unrelated manual roles', async t => {
  const env = await environment(t);
  await run(env);
  const state = await readState(env);
  await select(env, ['updates', 'giveaways', 'pc']);
  assert.ok(env.members.get(USER).has(env.manual.id));
  for (const key of ['updates', 'giveaways', 'pc']) assert.ok(env.members.get(USER).has(state.roleIds[key]));
  assert.ok(!env.members.get(USER).has(state.roleIds.member));
  await select(env, ['mobile']);
  assert.ok(env.members.get(USER).has(state.roleIds.mobile));
  for (const key of ['updates', 'giveaways', 'pc']) assert.ok(!env.members.get(USER).has(state.roleIds[key]));
  assert.ok(env.members.get(USER).has(env.manual.id));
  assert.deepEqual((await readState(env)).members[USER].selection, ['mobile']);
  await select(env, []);
  assert.deepEqual([...env.members.get(USER)].sort(), [GUILD, env.manual.id].sort());
});

test('role menus reject actor, guild, channel, nonce, expiry, bot, non-ephemeral and unapproved choices', async t => {
  for (const kind of ['actor', 'guild', 'channel', 'nonce', 'expiry', 'bot', 'public', 'choice', 'duplicate', 'foreign']) {
    const env = await environment(t);
    await run(env);
    const form = await picker(env);
    const submitted = interaction(env, form.customId, { message: form.message, values: ['pc'] });
    if (kind === 'actor') submitted.user = { id: OTHER, bot: false };
    if (kind === 'guild') submitted.guildId = '100000000000000002';
    if (kind === 'channel') submitted.channelId = '200000000000000002';
    if (kind === 'nonce') submitted.customId = IDS.select + 'b'.repeat(24);
    if (kind === 'expiry') env.clock += 15 * 60_000;
    if (kind === 'bot') submitted.user.bot = true;
    if (kind === 'public') submitted.message = { ...submitted.message, flags: new MessageFlagsBitField(MessageFlags.IsComponentsV2) };
    if (kind === 'choice') submitted.values = ['member'];
    if (kind === 'duplicate') submitted.values = ['pc', 'pc'];
    if (kind === 'foreign') submitted.message = { ...submitted.message, author: { id: OTHER } };
    await handle(env, submitted);
    assert.equal(env.mutations.length, 0, kind);
  }
});

test('latest role picker invalidates earlier menus and a consumed selection cannot be replayed', async t => {
  const env = await environment(t);
  await run(env);
  const older = await picker(env);
  const current = await picker(env);
  await handle(env, interaction(env, older.customId, { message: older.message, values: ['pc'] }));
  assert.equal(env.mutations.length, 0);
  const first = interaction(env, current.customId, { message: current.message, values: ['mobile'] });
  await handle(env, first);
  const mutations = env.mutations.length;
  await handle(env, interaction(env, current.customId, { message: current.message, values: ['console'] }));
  assert.equal(env.mutations.length, mutations);
  assert.deepEqual((await readState(env)).members[USER].selection, ['mobile']);
});

test('old interaction watermarks preserve current choices and report that the action was already handled', async t => {
  const env = await environment(t);
  await run(env);
  await select(env, ['mobile']);
  const state = await readState(env);
  const form = await picker(env);
  const mutations = env.mutations.length;
  const older = interaction(env, form.customId, { id: state.members[USER].lastInteractionId,
    message: form.message, values: ['console'] });
  await handle(env, older);
  assert.match(content(older.calls.at(-1).payload), /already handled/);
  assert.doesNotMatch(content(older.calls.at(-1).payload), /✅/);
  const oldRules = interaction(env, IDS.rules, { id: state.members[USER].lastInteractionId });
  await handle(env, oldRules);
  assert.match(content(oldRules.calls.at(-1).payload), /already handled/);
  assert.doesNotMatch(content(oldRules.calls.at(-1).payload), /✅/);
  assert.equal(env.mutations.length, mutations);
  assert.deepEqual((await readState(env)).members[USER], state.members[USER]);
  assert.equal(env.members.get(USER).has(state.roleIds.member), false);
});

test('rules acknowledgement grants only the harmless badge and retains notification/platform choices', async t => {
  const env = await environment(t);
  await run(env);
  await select(env, ['pc', 'updates']);
  const state = await readState(env);
  await handle(env, interaction(env, IDS.rules));
  const updated = await readState(env);
  assert.equal(updated.members[USER].rulesReadAt, TIME);
  assert.deepEqual(updated.members[USER].selection, ['pc', 'updates']);
  assert.ok(env.members.get(USER).has(state.roleIds.member));
  const count = env.mutations.length;
  await handle(env, interaction(env, IDS.rules));
  assert.equal(env.mutations.length, count);
  assert.ok(env.members.get(USER).has(env.manual.id));
});

test('lost single-role PUT and DELETE responses recover the persisted desired set without duplicating effects', async t => {
  for (const kind of ['add', 'remove']) {
    const env = await environment(t);
    await run(env);
    if (kind === 'remove') await select(env, ['pc']);
    env.loseMutation = kind;
    await select(env, kind === 'add' ? ['pc'] : []);
    const state = await readState(env);
    assert.ok(state.members[USER].pending);
    const count = env.mutations.length;
    env.clock = state.members[USER].retryAt;
    await run(env);
    assert.equal(env.mutations.length, count, 'Authoritative recovery sees that the idempotent operation already succeeded.');
    const after = await readState(env);
    assert.equal(after.members[USER].pending, null);
    assert.deepEqual(after.members[USER].selection, kind === 'add' ? ['pc'] : []);
  }
});

test('a recovered lost role response cannot reuse the same picker nonce with a newer interaction and different choices', async t => {
  for (const kind of ['add', 'remove']) {
    const env = await environment(t); await run(env);
    if (kind === 'remove') await select(env, ['pc']);
    const form = await picker(env);
    env.loseMutation = kind;
    const wanted = kind === 'add' ? ['pc'] : [];
    await handle(env, interaction(env, form.customId, { message: form.message, values: wanted }));
    const pending = await readState(env);
    assert.ok(pending.members[USER].pending);
    const formFile = path.join(env.dataDir, 'member-hub', 'forms', USER + '.json');
    assert.equal(JSON.parse(await fs.readFile(formFile, 'utf8')).usedAt, null);
    env.clock = pending.members[USER].retryAt;
    await run(env);
    assert.equal((await readState(env)).members[USER].pending, null);
    const mutations = env.mutations.length;
    const replay = interaction(env, form.customId, { message: form.message, values: ['mobile'] });
    await handle(env, replay);
    assert.equal(env.mutations.length, mutations, 'A newer interaction must not reuse an already accepted picker.');
    assert.deepEqual((await readState(env)).members[USER].selection, wanted);
    assert.match(content(replay.calls.at(-1).payload), /already handled|already used/i);
  }
});

test('lost final form consumption cannot replay a completed choice or undo later manual membership and rules acknowledgement', async t => {
  const env = await environment(t); await run(env);
  const form = await picker(env);
  const formFile = path.join(env.dataDir, 'member-hub', 'forms', USER + '.json');
  const rename = fs.rename;
  let lost = false;
  const failure = t.mock.method(fs, 'rename', async (source, destination) => {
    if (!lost && destination === formFile && JSON.parse(await fs.readFile(source, 'utf8')).usedAt !== null) {
      lost = true; throw Object.assign(new Error('Lost form consumption write'), { code: 'EIO' });
    }
    return rename(source, destination);
  });
  await handle(env, interaction(env, form.customId, { message: form.message, values: ['pc'] }));
  failure.mock.restore();
  assert.equal(lost, true);
  const saved = await readState(env);
  assert.equal(saved.members[USER].pending, null);
  assert.deepEqual(saved.members[USER].selection, ['pc']);
  assert.equal(JSON.parse(await fs.readFile(formFile, 'utf8')).usedAt, null);
  env.members.get(USER).add(saved.roleIds.console);
  await handle(env, interaction(env, IDS.rules));
  const mutations = env.mutations.length;
  await handle(env, interaction(env, form.customId, { message: form.message, values: ['mobile'] }));
  assert.equal(env.mutations.length, mutations);
  const after = await readState(env);
  assert.deepEqual(after.members[USER].selection, ['pc']);
  assert.equal(after.members[USER].rulesReadAt, TIME);
  assert.ok(env.members.get(USER).has(saved.roleIds.console), 'A replay must not remove a later manual role.');
  assert.ok(env.members.get(USER).has(saved.roleIds.member));
  await select(env, ['mobile']);
  assert.deepEqual((await readState(env)).members[USER].selection, ['mobile'], 'A newly opened picker still permits an explicit new choice.');
});

test('accepted picker consumption is durable before role I/O and recovery cannot clobber a newer picker', async t => {
  const env = await environment(t); await run(env);
  const original = await picker(env);
  const acceptedNonce = original.customId.slice(IDS.select.length);
  let release; let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const waiting = new Promise(resolve => { release = resolve; });
  env.loseMutation = 'add';
  env.beforeRoleMutation = async () => {
    const saved = await readState(env);
    assert.equal(saved.members[USER].consumedFormNonce, acceptedNonce);
    assert.deepEqual(saved.members[USER].pending.selection, ['pc']);
    entered(); await waiting;
  };
  const first = interaction(env, original.customId, { message: original.message, values: ['pc'] });
  const accepting = handle(env, first);
  await started;
  const duplicate = interaction(env, original.customId, { message: original.message, values: ['console'] });
  const replaying = handle(env, duplicate);
  const newer = picker(env);
  assert.equal(duplicate.deferred, true, 'A queued choice is acknowledged before the older role write completes.');
  release();
  await Promise.all([accepting, replaying]);
  env.beforeRoleMutation = null;
  const latest = await newer;
  const formFile = path.join(env.dataDir, 'member-hub', 'forms', USER + '.json');
  const formBefore = await fs.readFile(formFile, 'utf8');
  assert.equal(JSON.parse(formBefore).nonce, latest.customId.slice(IDS.select.length));
  assert.equal(JSON.parse(formBefore).usedAt, null);
  assert.equal((await readState(env)).members[USER].consumedFormNonce, acceptedNonce);
  assert.deepEqual((await readState(env)).members[USER].pending.selection, ['pc']);
  assert.match(content(duplicate.calls.at(-1).payload), /already handled/);
  env.clock = (await readState(env)).members[USER].retryAt;
  await run(env);
  assert.equal(await fs.readFile(formFile, 'utf8'), formBefore, 'Old recovery must not consume or overwrite the fresh menu.');
  assert.equal(env.mutations.length, 1);
  await handle(env, interaction(env, latest.customId, { message: latest.message, values: ['mobile'] }));
  const after = (await readState(env)).members[USER];
  assert.deepEqual(after.selection, ['mobile']);
  assert.equal(after.consumedFormNonce, latest.customId.slice(IDS.select.length));
});

test('legacy picker forms reopen safely while already accepted legacy role intent still recovers', async t => {
  for (const pending of [false, true]) {
    const env = await environment(t); await run(env);
    const old = await picker(env);
    if (pending) {
      env.loseMutation = 'add';
      await handle(env, interaction(env, old.customId, { message: old.message, values: ['pc'] }));
      const saved = await readState(env);
      delete saved.members[USER].consumedFormNonce;
      await fs.writeFile(statePath(env), JSON.stringify(saved));
      env.clock = saved.members[USER].retryAt;
    }
    const formFile = path.join(env.dataDir, 'member-hub', 'forms', USER + '.json');
    const legacy = JSON.parse(await fs.readFile(formFile, 'utf8')); legacy.schema = 1;
    await fs.writeFile(formFile, JSON.stringify(legacy));
    await run(env);
    if (pending) {
      assert.equal((await readState(env)).members[USER].pending, null);
      assert.deepEqual((await readState(env)).members[USER].selection, ['pc']);
    }
    const before = env.mutations.length;
    const replay = interaction(env, old.customId, { message: old.message, values: ['mobile'] });
    await handle(env, replay);
    assert.equal(env.mutations.length, before);
    assert.match(content(replay.calls.at(-1).payload), /Open \*\*Choose Roles\*\* again/);
    await select(env, ['mobile']);
    assert.deepEqual((await readState(env)).members[USER].selection, ['mobile']);
  }
});

test('corrupt consumed picker evidence fails closed without resetting preferences or changing roles', async t => {
  for (const broken of ['not-a-nonce', null, 1, {}]) {
    const env = await environment(t); await run(env); await select(env, ['pc']);
    const saved = await readState(env); saved.members[USER].consumedFormNonce = broken;
    const bytes = JSON.stringify(saved); await fs.writeFile(statePath(env), bytes);
    const mutations = env.mutations.length;
    assert.equal((await run(env)).code, 'STATE_INVALID');
    const opening = interaction(env, IDS.roles); await handle(env, opening);
    assert.match(content(opening.calls.at(-1).payload), /role picker could not be opened/);
    assert.equal(env.mutations.length, mutations);
    assert.equal(await fs.readFile(statePath(env), 'utf8'), bytes);
  }
});

test('a deleted public hub does not block a previously consented role-change retry or recreate the panel', async t => {
  const env = await environment(t);
  await run(env);
  env.rejectMutation = 'add';
  await select(env, ['pc']);
  const pending = await readState(env);
  assert.ok(pending.members[USER].pending);
  assert.equal(env.members.get(USER).has(pending.roleIds.pc), false);
  env.channel.messages.cache.clear();
  env.clock = pending.members[USER].retryAt;
  const result = await run(env);
  assert.equal(result.code, 'MESSAGE_UNAVAILABLE');
  assert.equal((await readState(env)).members[USER].pending, null);
  assert.deepEqual((await readState(env)).members[USER].selection, ['pc']);
  assert.ok(env.members.get(USER).has(pending.roleIds.pc));
  assert.ok(env.members.get(USER).has(env.manual.id));
  assert.equal(env.sends, 1);
  assert.equal(env.channel.messages.cache.size, 0);
  assert.equal(env.creates.length, 8);
});

test('a deleted public hub cannot authorize a new picker, role preference or rules acknowledgement', async t => {
  for (const kind of ['picker', 'preferences', 'rules']) {
    const env = await environment(t); await run(env);
    const form = kind === 'preferences' ? await picker(env) : null;
    const event = interaction(env, form?.customId || (kind === 'rules' ? IDS.rules : IDS.roles),
      form ? { message: form.message, values: ['pc'] } : {});
    const before = await fs.readFile(statePath(env), 'utf8');
    env.channel.messages.cache.clear();
    await handle(env, event);
    assert.equal(env.mutations.length, 0, kind);
    assert.equal(await fs.readFile(statePath(env), 'utf8'), before, 'A stale source cannot save new consent.');
    assert.equal(env.sends, 1, 'An interaction must not recreate the deleted panel.');
    assert.equal(components(event.calls.at(-1).payload).some(item => item.type === ComponentType.StringSelect), false);
    if (form) assert.equal(JSON.parse(await fs.readFile(path.join(env.dataDir, 'member-hub', 'forms', USER + '.json'), 'utf8')).usedAt, null);
  }
});

test('new hub consent checks public visibility after the exact source message read', async t => {
  for (const kind of ['preferences', 'rules']) {
    const env = await environment(t); await run(env);
    const form = kind === 'preferences' ? await picker(env) : null;
    const before = await fs.readFile(statePath(env), 'utf8');
    const event = interaction(env, form?.customId || IDS.rules, form ? { message: form.message, values: ['pc'] } : {});
    let changed = false;
    env.beforeMessageFetch = async query => {
      if (!query.message) return;
      changed = true; env.private = true;
    };
    await handle(env, event);
    assert.equal(changed, true, 'New consent must check the actual saved source message.');
    assert.equal(env.mutations.length, 0, kind);
    assert.equal(await fs.readFile(statePath(env), 'utf8'), before, 'Source privacy changed before the consent commit.');
  }
});

test('a role menu that expires during source verification cannot commit new preferences', async t => {
  const env = await environment(t); await run(env);
  const form = await picker(env);
  const before = await fs.readFile(statePath(env), 'utf8');
  let expired = false;
  env.beforeMessageFetch = async query => {
    if (!query.message) return;
    expired = true; env.clock += 15 * 60_000;
  };
  const event = interaction(env, form.customId, { message: form.message, values: ['pc'] });
  await handle(env, event);
  assert.equal(expired, true);
  assert.equal(env.mutations.length, 0);
  assert.equal(await fs.readFile(statePath(env), 'utf8'), before);
  assert.match(content(event.calls.at(-1).payload), /expired|fresh|again/i);
});

test('new role consent revalidates the persisted form and panel after remote checks', async t => {
  for (const kind of ['nonce', 'userId', 'guildId', 'channelId', 'sourceMessageId', 'usedAt', 'panel']) {
    const env = await environment(t); await run(env);
    const form = await picker(env);
    const before = await fs.readFile(statePath(env), 'utf8');
    const filename = path.join(env.dataDir, kind === 'panel' ? 'member-hub-panel.json' : path.join('member-hub', 'forms', USER + '.json'));
    let replaced;
    env.beforeMessageFetch = async query => {
      if (!query.message || replaced) return;
      const current = JSON.parse(await fs.readFile(filename, 'utf8'));
      if (kind === 'panel') current.messageId = '500000000000000099';
      else if (kind === 'nonce') current.nonce = 'f'.repeat(24);
      else if (kind === 'usedAt') current.usedAt = env.clock;
      else current[kind] = '900000000000000099';
      replaced = JSON.stringify(current);
      await fs.writeFile(filename, replaced);
    };
    const event = interaction(env, form.customId, { message: form.message, values: ['pc'] });
    await handle(env, event);
    assert.ok(replaced, kind);
    assert.equal(env.mutations.length, 0, kind);
    assert.equal(await fs.readFile(statePath(env), 'utf8'), before, kind);
    assert.equal(await fs.readFile(filename, 'utf8'), replaced, 'An invalidated form or binding is not overwritten.');
  }
});

test('rules acknowledgement revalidates its saved source binding before accepting consent', async t => {
  const env = await environment(t); await run(env);
  const before = await fs.readFile(statePath(env), 'utf8');
  const filename = path.join(env.dataDir, 'member-hub-panel.json');
  let changed = false;
  env.beforeMessageFetch = async query => {
    if (!query.message || changed) return;
    changed = true;
    const panel = JSON.parse(await fs.readFile(filename, 'utf8'));
    panel.messageId = '500000000000000099';
    await fs.writeFile(filename, JSON.stringify(panel));
  };
  await handle(env, interaction(env, IDS.rules));
  assert.equal(changed, true);
  assert.equal(env.mutations.length, 0);
  assert.equal(await fs.readFile(statePath(env), 'utf8'), before);
});

test('an uncertain source read leaves new consent unconsumed and a later explicit retry remains usable', async t => {
  const env = await environment(t); await run(env);
  const form = await picker(env);
  const before = await fs.readFile(statePath(env), 'utf8');
  const filename = path.join(env.dataDir, 'member-hub', 'forms', USER + '.json');
  let reads = 0;
  env.beforeMessageFetch = async query => {
    if (!query.message) return;
    reads++;
    throw Object.assign(new Error('Lost read response'), { code: 'ECONNRESET' });
  };
  await handle(env, interaction(env, form.customId, { message: form.message, values: ['pc'] }));
  assert.equal(reads, 1);
  assert.equal(env.mutations.length, 0);
  assert.equal(await fs.readFile(statePath(env), 'utf8'), before);
  assert.equal(JSON.parse(await fs.readFile(filename, 'utf8')).usedAt, null);
  env.beforeMessageFetch = null;
  await handle(env, interaction(env, form.customId, { message: form.message, values: ['pc'] }));
  assert.deepEqual((await readState(env)).members[USER].selection, ['pc']);
  assert.equal(env.mutations.length, 1);
});

test('fresh source checks preserve real SDK private reply ownership and reject another application', async t => {
  const sdk = new Client({ intents: [] });
  for (const foreign of [false, true]) {
    const env = await environment(t); await run(env);
    const form = await picker(env);
    const message = new Message(sdk, { id: form.message.id, channel_id: CHANNEL, guild_id: GUILD,
      author: { id: BOT, bot: true, username: 'Pet Crackers', discriminator: '0' },
      webhook_id: BOT, application_id: foreign ? OTHER : BOT,
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, components: form.message.components });
    await handle(env, interaction(env, form.customId, { message, values: ['pc'] }));
    assert.equal(env.mutations.length, foreign ? 0 : 1);
    if (!foreign) assert.deepEqual((await readState(env)).members[USER].selection, ['pc']);
    else assert.equal((await readState(env)).members[USER], undefined);
  }
});

test('permission, hierarchy or channel-overwrite changes after opening a menu block member mutations', async t => {
  for (const kind of ['permission', 'hierarchy', 'access']) {
    const env = await environment(t);
    await run(env);
    const form = await picker(env);
    const state = await readState(env);
    const target = env.roles.get(state.roleIds.pc);
    if (kind === 'permission') env.me.permissions.remove(P.ManageRoles);
    if (kind === 'hierarchy') target.position = 101;
    if (kind === 'access') env.channel.permissionOverwrites.cache.set(target.id, { allow: new PermissionsBitField([P.ViewChannel]), deny: new PermissionsBitField() });
    await handle(env, interaction(env, form.customId, { message: form.message, values: ['pc'] }));
    assert.equal(env.mutations.length, 0, kind);
    assert.ok((await readState(env)).members[USER].pending, 'Requested choice remains durable for a safe later retry.');
  }
});

test('a new private-channel allow introduced during member lookup blocks assignment and retains a safely retryable selection', async t => {
  const env = await environment(t); await run(env);
  const form = await picker(env); const before = await readState(env);
  const roleId = before.roleIds.pc;
  const channelId = '200000000000000099';
  const overwrite = { id: roleId, type: 0, allow: new PermissionsBitField(P.ViewChannel), deny: new PermissionsBitField() };
  let inserted = false;
  env.beforeFetch = async kind => {
    if (kind !== 'member' || inserted) return;
    inserted = true;
    env.guild.channels.cache.set(channelId, { id: channelId, guildId: GUILD, type: ChannelType.GuildText,
      permissionOverwrites: { cache: new Collection([[roleId, overwrite]]) } });
  };
  await handle(env, interaction(env, form.customId, { message: form.message, values: ['pc'] }));
  assert.equal(inserted, true); assert.equal(env.mutations.length, 0);
  const waiting = await readState(env); assert.deepEqual(waiting.members[USER].pending.selection, ['pc']);
  assert.equal(env.members.get(USER).has(roleId), false);
  env.beforeFetch = null;
  env.guild.channels.cache.get(channelId).permissionOverwrites.cache.delete(roleId);
  env.clock += 31_000;
  assert.equal((await run(env)).status, 'complete');
  const finished = await readState(env); assert.equal(finished.members[USER].pending, null);
  assert.deepEqual(finished.members[USER].selection, ['pc']); assert.equal(env.members.get(USER).has(roleId), true);
  assert.equal(env.mutations.filter(item => item.kind === 'add' && item.roleId === roleId).length, 1);
  assert.ok(env.members.get(USER).has(env.manual.id)); assert.equal(env.creates.length, 8);
});

test('a new restrictive deny between role mutations blocks removal, then a safe retry finishes only the remaining change', async t => {
  const env = await environment(t); await run(env); await select(env, ['pc']);
  const form = await picker(env); const before = await readState(env);
  const pcId = before.roleIds.pc; const updatesId = before.roleIds.updates;
  const channelId = '200000000000000099'; const start = env.mutations.length;
  env.beforeRoleMutation = async (kind, roleId) => {
    if (kind !== 'add' || roleId !== updatesId) return;
    env.guild.channels.cache.set(channelId, { id: channelId, guildId: GUILD, type: ChannelType.GuildText,
      permissionOverwrites: { cache: new Collection([[pcId, { id: pcId, type: 0,
        allow: new PermissionsBitField(), deny: new PermissionsBitField(P.ViewChannel) }]]) } });
    env.beforeRoleMutation = null;
  };
  await handle(env, interaction(env, form.customId, { message: form.message, values: ['updates'] }));
  assert.deepEqual(env.mutations.slice(start).map(item => [item.kind, item.roleId]), [['add', updatesId]]);
  assert.equal(env.members.get(USER).has(pcId), true);
  assert.deepEqual((await readState(env)).members[USER].pending.selection, ['updates']);
  env.guild.channels.cache.get(channelId).permissionOverwrites.cache.delete(pcId);
  env.clock += 31_000;
  assert.equal((await run(env)).status, 'complete');
  assert.deepEqual(env.mutations.slice(start).map(item => [item.kind, item.roleId]), [['add', updatesId], ['remove', pcId]]);
  const finished = await readState(env); assert.equal(finished.members[USER].pending, null);
  assert.deepEqual(finished.members[USER].selection, ['updates']); assert.equal(env.members.get(USER).has(pcId), false);
  assert.equal(env.members.get(USER).has(updatesId), true); assert.ok(env.members.get(USER).has(env.manual.id));
});

test('guild privilege or hierarchy changes between preference writes block the next grant and recover the same selection safely', async t => {
  for (const change of ['privilege', 'hierarchy']) {
    const env = await environment(t); await run(env);
    const form = await picker(env); const before = await readState(env);
    const pcId = before.roleIds.pc; const updatesId = before.roleIds.updates;
    const target = env.roles.get(pcId); const position = target.position;
    env.beforeRoleMutation = async (kind, roleId) => {
      if (kind !== 'add' || roleId !== updatesId) return;
      if (change === 'privilege') target.permissions.add(P.Administrator); else target.position = 101;
      env.beforeRoleMutation = null;
    };
    await handle(env, interaction(env, form.customId, { message: form.message, values: ['updates', 'pc'] }));
    assert.deepEqual(env.mutations.map(item => [item.kind, item.roleId]), [['add', updatesId]], change);
    assert.equal(env.members.get(USER).has(pcId), false);
    const pending = await readState(env); assert.deepEqual(pending.members[USER].pending.selection, ['pc', 'updates']);
    target.permissions = new PermissionsBitField(); target.position = position;
    env.clock = pending.members[USER].retryAt;
    assert.equal((await run(env)).status, 'complete');
    assert.deepEqual(env.mutations.map(item => [item.kind, item.roleId]), [['add', updatesId], ['add', pcId]]);
    assert.equal((await readState(env)).members[USER].pending, null); assert.equal(env.creates.length, 8);
    assert.ok(env.members.get(USER).has(env.manual.id));
  }
});

test('a slow role mutation does not delay a second interaction acknowledgement and user choices remain serialized', async t => {
  const env = await environment(t);
  await run(env);
  const form = await picker(env);
  let release;
  let start;
  const started = new Promise(resolve => { start = resolve; });
  env.beforeRoleMutation = async () => { start(); await new Promise(resolve => { release = resolve; }); env.beforeRoleMutation = null; };
  const pending = handle(env, interaction(env, form.customId, { message: form.message, values: ['pc'] }));
  await started;
  const profile = interaction(env, IDS.profile);
  const following = handle(env, profile);
  assert.equal(profile.deferred, true);
  const other = interaction(env, IDS.guide, { user: { id: OTHER, bot: false } });
  await handle(env, other);
  assert.equal(other.calls.at(-1).method, 'edit');
  release();
  await Promise.all([pending, following]);
  assert.deepEqual((await readState(env)).members[USER].selection, ['pc']);
});

test('a removed index with a surviving panel or corrupt saved state cannot reset bindings or create replacements', async t => {
  const env = await environment(t);
  await run(env);
  await fs.unlink(statePath(env));
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.equal(env.creates.length, 8);
  assert.equal(env.sends, 1);
  await fs.writeFile(statePath(env), '{broken');
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.equal(await fs.readFile(statePath(env), 'utf8'), '{broken');
});

test('real SDK private profile keeps maximum current role names, pending choices and progress inside flat V2 limits', () => {
  const roles = ROLE_SPECS.map(spec => ({ key: spec.key, name: '@**[]<>\\'.repeat(12), state: 'held', changed: true }));
  const emojiIds = Object.fromEntries([...new Set([...ROLE_SPECS.map(spec => spec.icon), 'pc_star', 'pc_trophy', 'pc_book', 'pc_refresh'])]
    .map(name => [name, '800000000000000001']));
  const progress = { userId: USER, xp: 105, level: 1, levelProgressPercent: 1, nextLevel: 2, xpToNextLevel: 295,
    earnedMilestone: 1, nextMilestone: 5, xpToNextMilestone: 2395, roleUpdatePending: true };
  for (const payload of [
    buildMemberProfile({ userId: USER, roles, progress, rulesReadAt: TIME, emojiIds,
      pending: { kind: 'preferences', selection: SELECTABLE.map(spec => spec.key) } }),
    buildMemberProfile({ userId: USER }),
  ]) {
    validateV2(payload); assert.ok(Number(payload.flags) & MessageFlags.Ephemeral);
    assert.equal(components(payload).some(item => item.custom_id), false, 'Keep actions on the already owned public hub.');
  }
  const payload = buildMemberProfile({ userId: USER, roles, progress });
  assert.match(content(payload), /@\u200B/); assert.match(content(payload), /\\\*/);
  assert.match(content(payload), /renamed from Game Updates/);
  assert.throws(() => buildMemberProfile({ userId: OTHER, progress }), TypeError);
});

test('My Profile shows only the caller’s real 105 XP, current roles and separate pending choice without writes or retries', async t => {
  const env = await environment(t); await run(env); const state = await readState(env);
  const requestId = '700000000000000001';
  state.members[USER] = memberRecord({ rulesReadAt: TIME, lastInteractionId: requestId,
    pending: { kind: 'preferences', selection: ['playtests', 'mobile'], interactionId: requestId, requestedAt: TIME } });
  await fs.writeFile(statePath(env), JSON.stringify(state));
  for (const key of ['member', 'updates', 'pc']) env.members.get(USER).add(state.roleIds[key]);
  await seedProgress(env, 105, { roleWork: true });
  env.me.permissions = new PermissionsBitField();
  const before = await fs.readFile(statePath(env), 'utf8');
  const xpBefore = await fs.readFile(path.join(env.dataDir, 'leveling.json'), 'utf8');
  const mutations = env.mutations.length; const creates = env.creates.length; const sends = env.sends; const edits = env.edits;
  let writes = 0;
  t.mock.method(fs, 'writeFile', async () => { writes++; throw new Error('Viewing a profile cannot write.'); });
  const click = interaction(env, IDS.profile); await handle(env, click);
  const result = content(click.calls.at(-1).payload);
  assert.match(result, /Level 1.*105 XP/); assert.match(result, /295 XP until \*\*Level 2/);
  assert.match(result, /Level 5 · 2,395 XP/); assert.match(result, /level role update is waiting/);
  assert.match(result, /Community Badge & Rules/); assert.match(result, /Community Member\*\* · Held/);
  assert.match(result, /Current Notification Roles[\s\S]*Game Updates/);
  assert.match(result, /Current Platform Roles[\s\S]*PC Player/);
  assert.match(result, /Saved Change Pending[\s\S]*Playtest Ping · Mobile Player/);
  assert.equal(result.includes(OTHER), false); assert.equal(result.includes('9,999'), false); assert.equal(result.includes('Moderator'), false);
  assert.equal(click.calls[0].method, 'defer'); assert.equal(writes, 0);
  assert.equal(await fs.readFile(statePath(env), 'utf8'), before);
  assert.equal(await fs.readFile(path.join(env.dataDir, 'leveling.json'), 'utf8'), xpBefore);
  assert.equal(env.mutations.length, mutations); assert.equal(env.creates.length, creates);
  assert.equal(env.sends, sends); assert.equal(env.edits, edits);
});

test('My Profile handles a genuine new-member zero and maximum level without promising another milestone', async t => {
  const env = await environment(t); await run(env);
  const saved = await seedProgress(env, 105); delete saved.members[USER];
  await fs.writeFile(path.join(env.dataDir, 'leveling.json'), JSON.stringify(saved));
  const start = interaction(env, IDS.profile); await handle(env, start);
  assert.match(content(start.calls.at(-1).payload), /Level 0.*0 XP/);
  assert.match(content(start.calls.at(-1).payload), /100 XP until \*\*Level 1/);
  await seedProgress(env, 1_000_000);
  const maximum = interaction(env, IDS.profile); await handle(env, maximum); const text = content(maximum.calls.at(-1).payload);
  assert.match(text, /Level 100.*1,000,000 XP/); assert.match(text, /Maximum level reached/);
  assert.doesNotMatch(text, /Level 101|Next role milestone/);
  assert.deepEqual(env.mutations, []);
});

test('unavailable, corrupt or foreign-bound XP remains unavailable while the caller’s current roles stay visible', async t => {
  const env = await environment(t); await run(env); const state = await readState(env);
  env.members.get(USER).add(state.roleIds.updates);
  const valid = await seedProgress(env, 105); const filename = path.join(env.dataDir, 'leveling.json');
  for (const saved of [null, '{broken', JSON.stringify({ ...valid, guildId: '100000000000000002' }), JSON.stringify({ ...valid, botId: OTHER })]) {
    if (saved === null) await fs.unlink(filename); else await fs.writeFile(filename, saved);
    const click = interaction(env, IDS.profile); await handle(env, click); const text = content(click.calls.at(-1).payload);
    assert.match(text, /saved progress is unavailable/); assert.match(text, /Game Updates/);
    assert.doesNotMatch(text, /0 XP|Level 0|105 XP/);
    if (saved === null) await assert.rejects(() => fs.stat(filename), { code: 'ENOENT' });
    else assert.equal(await fs.readFile(filename, 'utf8'), saved);
  }
  assert.deepEqual(env.mutations, []); assert.equal(env.creates.length, 8);
});

test('My Profile uses current names and exact saved role IDs without adopting replacements or repairing manual membership', async t => {
  const env = await environment(t); await run(env); const state = await readState(env); await seedProgress(env, 105);
  const renamed = env.roles.get(state.roleIds.updates); renamed.name = 'News @everyone **';
  env.members.get(USER).add(renamed.id);
  const replacement = env.addRole('Game Updates'); env.members.get(USER).add(replacement.id);
  env.roles.delete(state.roleIds.pc);
  const pcReplacement = env.addRole('PC Player'); env.members.get(USER).add(pcReplacement.id);
  env.roles.get(state.roleIds.giveaways).permissions = new PermissionsBitField([P.ManageMessages]);
  env.members.get(USER).add(state.roleIds.giveaways);
  const before = await fs.readFile(statePath(env), 'utf8'); const membership = [...env.members.get(USER)];
  const created = env.creates.length; const mutations = env.mutations.length;
  const click = interaction(env, IDS.profile); await handle(env, click); const text = content(click.calls.at(-1).payload);
  assert.match(text, /News @\u200Beveryone \\\*\\\*/); assert.match(text, /renamed from Game Updates/);
  assert.match(text, /PC Player\*\* — no longer available/);
  assert.match(text, /Giveaway Ping\*\* \(configuration changed\)/);
  assert.match(text, /Community Member\*\* · Not currently held/);
  assert.equal(text.includes(replacement.id), false); assert.equal(text.includes(pcReplacement.id), false);
  assert.equal(await fs.readFile(statePath(env), 'utf8'), before);
  assert.deepEqual([...env.members.get(USER)], membership);
  assert.equal(env.creates.length, created); assert.equal(env.mutations.length, mutations);
});

test('unavailable or malformed fresh roles never hide valid XP or claim that cached membership is current', async t => {
  const env = await environment(t); await run(env); await seedProgress(env, 105);
  for (const configure of [
    () => { env.rolesError = new Error('Role endpoint unavailable'); },
    () => { env.rolesResult = new Collection(); },
    () => { env.memberError = Object.assign(new Error('Unknown member'), { code: 10007 }); },
    () => { env.rolesResult = new Collection([...env.roles].map(([id, role]) => [id, { ...role, guild: { id: OTHER } }])); },
  ]) {
    env.rolesError = null; env.rolesResult = null; env.memberError = null; configure();
    const click = interaction(env, IDS.profile); await handle(env, click); const text = content(click.calls.at(-1).payload);
    assert.match(text, /Level 1.*105 XP/); assert.match(text, /current roles could not be verified/);
    assert.doesNotMatch(text, /No notification roles currently held|No platform roles currently held/);
  }
  assert.deepEqual(env.mutations, []);
});

test('profile ACK precedes slow role reads and uncertain acknowledgements or foreign sources never read a profile', async t => {
  const env = await environment(t); await run(env); await seedProgress(env, 105);
  let release; let entered;
  const started = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  env.beforeFetch = async kind => { if (kind === 'roles') { entered(); await held; } };
  const click = interaction(env, IDS.profile); const reading = handle(env, click); await started;
  assert.equal(click.deferred, true); assert.equal(click.calls[0].method, 'defer');
  release(); await reading; env.beforeFetch = null;
  assert.match(content(click.calls.at(-1).payload), /105 XP/);

  const fetches = env.fetches; env.beforeAck = async () => { throw new Error('Lost initial acknowledgement'); };
  const uncertain = interaction(env, IDS.profile); await handle(env, uncertain);
  assert.equal(uncertain.calls.length, 1); assert.equal(env.fetches, fetches); env.beforeAck = null;
  const foreign = interaction(env, IDS.profile, { message: { ...click.message, author: { id: OTHER } } });
  await handle(env, foreign);
  assert.match(content(foreign.calls.at(-1).payload), /current welcome panel/);
  assert.doesNotMatch(content(foreign.calls.at(-1).payload), /105 XP/); assert.equal(env.fetches, fetches);
  assert.deepEqual(env.mutations, []);
});

test('guide and icon failures describe read-only pages and a stale rules action points back to the actual rules control', async t => {
  const env = await environment(t); await run(env);
  const goodState = await fs.readFile(statePath(env), 'utf8');
  await fs.writeFile(statePath(env), '{broken');
  for (const [id, title] of [[IDS.guide, 'Server Guide'], [IDS.icons, 'Icon Pack'], [IDS.profile, 'Community Profile']]) {
    const opened = interaction(env, id); await handle(env, opened);
    const text = content(opened.calls.at(-1).payload);
    assert.ok(text.includes(title));
    assert.match(text, /could not be loaded/);
    assert.doesNotMatch(text, /profile change|Saved changes|retried automatically|Choose Roles/);
  }
  await fs.writeFile(statePath(env), goodState);
  const staleRules = interaction(env, IDS.rules, { message: { ...env.channel.messages.cache.first(), author: { id: OTHER } } });
  await handle(env, staleRules);
  const text = content(staleRules.calls.at(-1).payload);
  assert.match(text, /Server Rules/); assert.match(text, /I've Read the Rules/);
  assert.doesNotMatch(text, /Choose Roles|Saved changes|retried automatically/);
  assert.deepEqual(env.mutations, []);
});

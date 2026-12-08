'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Client, Collection, ChannelType, PermissionFlagsBits: P, PermissionsBitField } = require('../bot/node_modules/discord.js');
const { LAYOUT, LAYOUT_VERSION, provisionServerLayout } = require('../bot/server-layout.cjs');

const BOT_ID = '300000000000000001';
const GUILD_ID = '100000000000000001';
const memberPermissions = new PermissionsBitField([
  P.ViewChannel, P.ReadMessageHistory, P.SendMessages, P.AddReactions,
  P.CreatePublicThreads, P.CreatePrivateThreads, P.SendMessagesInThreads,
  P.Connect, P.Speak, P.AttachFiles, P.EmbedLinks,
]);
const botPermissions = new PermissionsBitField([
  ...memberPermissions.toArray(), P.ManageChannels, P.ManageRoles,
]);

function permissions(value) { return new PermissionsBitField(value ?? 0n); }
function overwriteSnapshot(channel) {
  return [...channel.permissionOverwrites.cache.values()].map(item => ({
    id: item.id, allow: item.allow.bitfield.toString(), deny: item.deny.bitfield.toString(),
  }));
}

function makeGuild({ id = GUILD_ID, mePermissions = botPermissions } = {}) {
  const channels = new Collection();
  const mutations = [];
  let nextId = 200000000000000000n;
  const everyone = { id, permissions: memberPermissions };
  const me = { id: BOT_ID, permissions: permissions(mePermissions) };
  const guild = {
    id, name: 'Pet Crackers', available: true,
    features: [],
    roles: { everyone, cache: new Collection([[id, everyone]]) },
    members: { me, fetchMe: async () => me },
  };
  const botRole = { id: '310000000000000001', guild, permissions: permissions(mePermissions) };
  everyone.guild = guild; me.guild = guild; me._roles = [botRole.id];
  Object.defineProperty(me, 'permissions', { get: () => new PermissionsBitField(everyone.permissions.bitfield | botRole.permissions.bitfield),
    set: value => { botRole.permissions = permissions(value); } });
  guild.roles.cache.set(botRole.id, botRole);
  guild.roles.fetch = async () => new Collection(guild.roles.cache);

  function makeChannel(options) {
    const channelId = options.id || (++nextId).toString();
    const parentId = options.parentId ?? options.parent?.id ?? options.parent ?? null;
    const inherited = parentId ? channels.get(parentId)?.permissionOverwrites.cache : null;
    const rawOverwrites = options.permissionOverwrites ?? (inherited ? [...inherited.values()] : []);
    const cache = new Collection(rawOverwrites.map(item => [item.id, {
      id: item.id, type: item.type ?? (item.id === BOT_ID ? 1 : 0),
      allow: permissions(item.allow), deny: permissions(item.deny),
    }]));
    const channel = {
      id: channelId, guild, guildId: guild.id, name: options.name, type: options.type,
      parentId, parent: parentId ? channels.get(parentId) : null,
      topic: options.topic ?? null, rawPosition: options.position ?? channels.size,
      position: options.position ?? channels.size,
      viewable: options.viewable ?? true,
      manageable: true,
      flags: { bitfield: options.flags ?? 0n },
      permissionOverwrites: {
        cache,
        edit: async () => { throw new Error('Existing overwrites must not be changed by channel setup.'); },
        set: async () => { throw new Error('Existing overwrites must not be replaced by channel setup.'); },
      },
      permissionsFor(subject) {
        const subjectId = typeof subject === 'string' ? subject : subject?.id;
        let bits = subjectId === BOT_ID ? me.permissions.bitfield : everyone.permissions.bitfield;
        const general = cache.get(id);
        if (general) bits = (bits & ~general.deny.bitfield) | general.allow.bitfield;
        const personal = cache.get(subjectId);
        if (subjectId !== id && personal) bits = (bits & ~personal.deny.bitfield) | personal.allow.bitfield;
        return new PermissionsBitField(bits);
      },
      edit: options => guild.channels.edit(channel, options),
    };
    channels.set(channelId, channel);
    return channel;
  }

  guild.channels = {
    cache: channels,
    fetch: async channelId => channelId ? channels.get(channelId) ?? null : new Collection(channels),
    async create(options) {
      await guild.beforeMutation?.();
      mutations.push({ method: 'create', options });
      const channel = makeChannel(options);
      if (guild.loseResponseOnce && options.type !== ChannelType.GuildCategory) {
        guild.loseResponseOnce = false;
        const error = new Error('Simulated connection loss after Discord created the channel.');
        error.code = 'ECONNRESET';
        throw error;
      }
      return channel;
    },
    async edit(value, options) {
      await guild.beforeMutation?.();
      const channel = typeof value === 'string' ? channels.get(value) : value;
      assert.ok(channel, 'The edit target must already exist.');
      assert.equal(options.permissionOverwrites, undefined, 'Channel edits must preserve existing permission overwrites.');
      assert.equal(options.position, undefined, 'Move the channel before applying its final position.');
      assert.equal(options.type, undefined, 'Existing compatible channel types must be preserved.');
      if (Object.hasOwn(options, 'parent')) assert.equal(options.lockPermissions, false);
      mutations.push({ method: 'edit', id: channel.id, options });
      for (const key of ['name', 'topic']) if (Object.hasOwn(options, key)) channel[key] = options[key];
      if (Object.hasOwn(options, 'parent')) {
        channel.parentId = options.parent?.id ?? options.parent ?? null;
        channel.parent = channels.get(channel.parentId) ?? null;
      }
      return channel;
    },
    async setPosition(value, position, options) {
      await guild.beforeMutation?.();
      const channel = typeof value === 'string' ? channels.get(value) : value;
      assert.ok(channel, 'The position target must already exist.');
      mutations.push({ method: 'setPosition', id: channel.id, position, parentId: channel.parentId, options });
      channel.rawPosition = channel.position = position;
      return channel;
    },
  };
  guild.addExisting = makeChannel;
  guild.mutations = mutations;
  return guild;
}

function makeClient(guilds) {
  const client = { user: { id: BOT_ID }, guilds: { cache: new Collection(guilds.map(guild => [guild.id, guild])) } };
  for (const guild of guilds) guild.client = client;
  return client;
}

async function environment(t, options = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pet-crackers-layout-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const guild = makeGuild(options);
  return { dataDir, guild, client: makeClient([guild]) };
}

async function run(env) {
  return provisionServerLayout(env.client, { dataDir: env.dataDir, log() {} });
}

test('creates the 12-channel layout with protected information channels and persists the guild before changes', async t => {
  const env = await environment(t);
  let checkedBinding = 0;
  env.guild.beforeMutation = async () => {
    const saved = JSON.parse(await fs.readFile(path.join(env.dataDir, 'server-layout.json'), 'utf8'));
    assert.equal(saved.guildId, GUILD_ID);
    checkedBinding++;
  };
  const result = await run(env);
  assert.equal(result.status, 'complete');
  assert.equal(result.version, LAYOUT_VERSION);
  const values = [...env.guild.channels.cache.values()];
  assert.equal(values.filter(channel => channel.type === ChannelType.GuildCategory).length, 4);
  assert.equal(values.filter(channel => channel.type !== ChannelType.GuildCategory).length, 12);
  assert.equal(checkedBinding, env.guild.mutations.length);
  assert.ok(checkedBinding >= 16);
  assert.equal(new Set(values.map(channel => channel.id)).size, 16);
  assert.deepEqual(values.filter(channel => channel.type === ChannelType.GuildCategory)
    .sort((a, b) => a.rawPosition - b.rawPosition).map(channel => channel.name), LAYOUT.map(group => group.name));
  for (const group of LAYOUT) {
    const parent = values.find(channel => channel.type === ChannelType.GuildCategory && channel.name === group.name);
    assert.ok(parent, 'Each planned category must exist.');
    const children = values.filter(channel => channel.parentId === parent.id);
    assert.deepEqual(children.map(channel => channel.name), group.channels.map(channel => channel.name));
    for (const spec of group.channels) {
      const channel = children.find(item => item.name === spec.name);
      assert.equal(channel.type, spec.type);
      assert.equal(channel.permissionsFor(env.guild.roles.everyone).has(P.ViewChannel), true);
      if (spec.readOnly) assert.equal(channel.permissionsFor(env.guild.roles.everyone).has(P.SendMessages), false);
    }
  }
  const saved = JSON.parse(await fs.readFile(path.join(env.dataDir, 'server-layout.json'), 'utf8'));
  assert.equal(saved.completedVersion, LAYOUT_VERSION);
  assert.equal(Object.keys(saved.channelIds).length, 12);
  const status = JSON.parse(await fs.readFile(path.join(env.dataDir, 'server-layout-status.json'), 'utf8'));
  assert.equal(status.status, 'complete');
});

test('a later startup does not create duplicates or undo a user rename after completed setup', async t => {
  const env = await environment(t);
  assert.equal((await run(env)).status, 'complete');
  const general = [...env.guild.channels.cache.values()].find(channel => channel.name.endsWith('general'));
  general.name = 'my-renamed-community-chat';
  const mutationCount = env.guild.mutations.length;
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.mutations.length, mutationCount);
  assert.equal(general.name, 'my-renamed-community-chat');
});

test('resumes after a channel was created but its response was lost without making a duplicate', async t => {
  const env = await environment(t);
  env.guild.loseResponseOnce = true;
  assert.equal((await run(env)).status, 'pending');
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.channels.cache.size, 16);
  assert.equal(env.guild.mutations.filter(item => item.method === 'create').length, 16);
  assert.equal(new Set([...env.guild.channels.cache.values()].map(channel => `${channel.parentId}/${channel.type}/${channel.name}`)).size, 16);
});

test('reuses a public existing general channel while preserving its channel permissions', async t => {
  const env = await environment(t);
  const oldGeneral = env.guild.addExisting({
    name: 'general', type: ChannelType.GuildText,
    permissionOverwrites: [{ id: GUILD_ID, allow: [P.ViewChannel], deny: [P.AttachFiles] }],
  });
  const before = overwriteSnapshot(oldGeneral);
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.channels.cache.size, 16);
  assert.ok(oldGeneral.name.endsWith('general'));
  assert.notEqual(oldGeneral.parentId, null);
  assert.deepEqual(overwriteSnapshot(oldGeneral), before);
  const moveIndex = env.guild.mutations.findIndex(item => item.method === 'edit' && item.id === oldGeneral.id);
  const sortIndex = env.guild.mutations.findIndex(item => item.method === 'setPosition' && item.id === oldGeneral.id);
  assert.ok(moveIndex >= 0 && sortIndex > moveIndex, 'A reused channel must be moved before it is sorted.');
  const sort = env.guild.mutations[sortIndex];
  assert.equal(sort.parentId, oldGeneral.parentId);
  assert.equal(sort.position, LAYOUT.find(group => group.key === 'community').channels.findIndex(channel => channel.key === 'general'));
  assert.equal(env.guild.mutations.filter(item => item.method === 'create').length, 15);
});

test('reuses an existing announcement channel without downgrading its type or creating a duplicate', async t => {
  const env = await environment(t);
  const announcements = env.guild.addExisting({
    name: '📣・announcement', type: ChannelType.GuildAnnouncement,
    permissionOverwrites: [{ id: GUILD_ID, allow: [P.ViewChannel], deny: [P.SendMessages] }],
  });
  const before = overwriteSnapshot(announcements);
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.channels.cache.size, 16);
  assert.equal(announcements.type, ChannelType.GuildAnnouncement);
  assert.equal(announcements.name, LAYOUT.flatMap(group => group.channels).find(channel => channel.key === 'announcements').name);
  assert.deepEqual(overwriteSnapshot(announcements), before);
  assert.equal(env.guild.mutations.filter(item => item.method === 'create').length, 15);
  assert.equal(env.guild.mutations.filter(item => item.method === 'create' && item.options.name.endsWith('announcements')).length, 0);
});

test('an existing private same-name channel is not moved, opened, or replaced', async t => {
  const env = await environment(t);
  const spec = LAYOUT.flatMap(group => group.channels).find(channel => channel.key === 'general');
  assert.ok(spec);
  const privateGeneral = env.guild.addExisting({
    name: spec.name, type: ChannelType.GuildText,
    permissionOverwrites: [{ id: GUILD_ID, deny: [P.ViewChannel] }],
  });
  const before = overwriteSnapshot(privateGeneral);
  const result = await run(env);
  assert.equal(result.status, 'pending');
  assert.equal(result.code, 'PRIVATE_CHANNEL_CONFLICT');
  assert.equal(env.guild.mutations.length, 0);
  assert.equal(env.guild.channels.cache.size, 1);
  assert.equal(privateGeneral.parentId, null);
  assert.deepEqual(overwriteSnapshot(privateGeneral), before);
});

test('multiple possible guilds and missing channel permissions do not mutate a server', async t => {
  const env = await environment(t);
  const other = makeGuild({ id: '100000000000000002' });
  env.client = makeClient([env.guild, other]);
  assert.equal((await run(env)).code, 'GUILD_SELECTION_REQUIRED');
  assert.equal(env.guild.mutations.length + other.mutations.length, 0);

  env.client = makeClient([env.guild]);
  env.guild.members.me.permissions = new PermissionsBitField(botPermissions.bitfield & ~P.ManageChannels);
  const result = await run(env);
  assert.equal(result.status, 'pending');
  assert.equal(result.code, 'MISSING_PERMISSIONS');
  assert.equal(env.guild.mutations.length, 0);
});

test('corrupt persisted state cannot silently bind setup to a different server', async t => {
  const env = await environment(t);
  await fs.writeFile(path.join(env.dataDir, 'server-layout.json'), '{broken-state');
  const result = await run(env);
  assert.equal(result.status, 'pending');
  assert.equal(result.code, 'STATE_INVALID');
  assert.equal(env.guild.mutations.length, 0);
  assert.equal(await fs.readFile(path.join(env.dataDir, 'server-layout.json'), 'utf8'), '{broken-state');
});

test('unknown channel or category creation is never repeated while absent and later appearance recovers', async t => {
  for (const kind of ['category', 'channel']) {
    const env = await environment(t); const create = env.guild.channels.create;
    let attempts = 0; let requested;
    env.guild.channels.create = async options => {
      const target = kind === 'category' ? options.type === ChannelType.GuildCategory : options.name === LAYOUT[0].channels[0].name;
      if (target && ++attempts === 1) { requested = options; throw Object.assign(new Error('Unknown outcome'), { code: 'ECONNRESET' }); }
      return create(options);
    };
    assert.equal((await run(env)).status, 'pending');
    assert.equal((await run(env)).code, 'CHANNEL_CREATE_UNCERTAIN', kind);
    assert.equal(attempts, 1, kind);
    const late = env.guild.addExisting(requested);
    assert.equal((await run(env)).status, 'complete', kind);
    const state = JSON.parse(await fs.readFile(path.join(env.dataDir, 'server-layout.json'), 'utf8'));
    assert.equal(kind === 'category' ? state.categoryIds.start : state.channelIds.welcome, late.id);
    assert.equal(state.pendingCreate, null);
    assert.equal(env.guild.channels.cache.size, 16, kind);
  }
});

test('a channel added during earlier setup work is freshly reused instead of duplicated', async t => {
  const env = await environment(t); let added;
  env.guild.beforeMutation = async () => { added ||= env.guild.addExisting({ name: 'rules', type: ChannelType.GuildText }); };
  assert.equal((await run(env)).status, 'complete');
  const state = JSON.parse(await fs.readFile(path.join(env.dataDir, 'server-layout.json'), 'utf8'));
  assert.equal(state.channelIds.rules, added.id);
  assert.equal(env.guild.channels.cache.size, 16);
  assert.equal(env.guild.mutations.filter(item => item.method === 'create').length, 15);
});

test('invalid completed maps, duplicate bindings and unknown version markers are preserved without setup', async t => {
  for (const invalid of ['empty-complete', 'duplicate-id', 'unknown-key', 'unknown-version']) {
    const env = await environment(t);
    const state = { schema: 1, guildId: GUILD_ID, categoryIds: {}, channelIds: {}, completedVersion: null };
    if (invalid === 'empty-complete') state.completedVersion = LAYOUT_VERSION;
    if (invalid === 'duplicate-id') { state.categoryIds.start = '200000000000000001'; state.channelIds.rules = state.categoryIds.start; }
    if (invalid === 'unknown-key') state.channelIds.unexpected = '200000000000000001';
    if (invalid === 'unknown-version') state.completedVersion = 'unknown-layout';
    const bytes = JSON.stringify(state);
    await fs.writeFile(path.join(env.dataDir, 'server-layout.json'), bytes);
    assert.equal((await run(env)).code, 'STATE_INVALID', invalid);
    assert.equal(env.guild.mutations.length, 0, invalid);
    assert.equal(await fs.readFile(path.join(env.dataDir, 'server-layout.json'), 'utf8'), bytes, invalid);
  }
});

test('missing layout with persistent feature evidence never guesses a guild or reads private payloads', async t => {
  for (const name of ['emoji-import.json', 'applications-panel.json', 'leveling-recovery.json', 'server-guard.json', 'giveaways.json', 'support-desk', 'server-health', 'community-history']) {
    const env = await environment(t, { id: '100000000000000002' });
    const evidence = path.join(env.dataDir, name);
    if (!name.endsWith('.json')) await fs.mkdir(evidence);
    else await fs.writeFile(evidence, 'PRIVATE PAYLOAD MUST NOT BE READ');
    const readFile = fs.readFile;
    const guard = t.mock.method(fs, 'readFile', async (filename, ...args) => {
      assert.notEqual(filename, evidence, 'Only existence evidence is needed.');
      return readFile(filename, ...args);
    });
    assert.equal((await run(env)).code, 'STATE_INVALID', name);
    guard.mock.restore();
    assert.equal(env.guild.mutations.length, 0, name);
    await assert.rejects(fs.stat(path.join(env.dataDir, 'server-layout.json')), { code: 'ENOENT' });
  }
});

test('ordinary failed-start status files and token directories do not prevent a fresh layout', async t => {
  const env = await environment(t);
  for (const name of ['emoji-import-status.json', 'server-layout-status.json', 'runner-status.json']) await fs.writeFile(path.join(env.dataDir, name), '{"status":"pending"}');
  await fs.mkdir(path.join(env.dataDir, 'secrets'));
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.channels.cache.size, 16);
});

test('malformed channel-create responses preserve uncertain intent instead of saving false bindings', async t => {
  const env = await environment(t); let attempts = 0;
  env.guild.channels.create = async () => { attempts++; return { id: '200000000000000099' }; };
  assert.equal((await run(env)).code, 'CHANNEL_STATE_UNCERTAIN');
  const state = JSON.parse(await fs.readFile(path.join(env.dataDir, 'server-layout.json'), 'utf8'));
  assert.deepEqual(state.categoryIds, {});
  assert.deepEqual(state.channelIds, {});
  assert.equal((await run(env)).code, 'CHANNEL_CREATE_UNCERTAIN');
  assert.equal(attempts, 1);
});

test('malformed authoritative channel lists stop setup before any Discord mutation', async t => {
  for (const invalid of ['null', 'bad-entry', 'wrong-key', 'foreign-guild']) {
    const env = await environment(t);
    const channel = env.guild.addExisting({ name: 'general', type: ChannelType.GuildText });
    if (invalid === 'foreign-guild') channel.guildId = '100000000000000002';
    env.guild.channels.fetch = async () => invalid === 'null' ? null
      : new Collection([[invalid === 'wrong-key' ? '200000000000000099' : channel.id, invalid === 'bad-entry' ? null : channel]]);
    assert.equal((await run(env)).code, 'CHANNEL_STATE_UNCERTAIN', invalid);
    assert.equal(env.guild.mutations.length, 0, invalid);
  }
});

test('a public channel made private during earlier setup is preserved and stops further setup', async t => {
  const env = await environment(t);
  const general = env.guild.addExisting({ name: 'general', type: ChannelType.GuildText,
    permissionOverwrites: [{ id: GUILD_ID, allow: [], deny: [] }] });
  let changed = false;
  env.guild.beforeMutation = async () => {
    if (!changed) { changed = true; general.permissionOverwrites.cache.get(GUILD_ID).deny.add(P.ViewChannel); }
  };
  assert.equal((await run(env)).code, 'PRIVATE_CHANNEL_CONFLICT');
  assert.equal(general.name, 'general'); assert.equal(general.parentId, null);
  assert.equal(general.permissionsFor(env.guild.roles.everyone).has(P.ViewChannel), false);
  assert.equal(env.guild.mutations.some(item => item.id === general.id), false);
});

test('concurrent layout starts serialize and only definite creation rejection permits another POST', async t => {
  const env = await environment(t);
  const results = await Promise.all([run(env), run(env)]);
  assert.ok(results.every(result => result.status === 'complete'));
  assert.equal(env.guild.mutations.filter(item => item.method === 'create').length, 16);
  for (const status of [403, 503]) {
    const other = await environment(t); const create = other.guild.channels.create; let attempts = 0;
    other.guild.channels.create = async options => {
      if (++attempts === 1) throw Object.assign(new Error('Request failed'), { status });
      return create(options);
    };
    assert.equal((await run(other)).status, 'pending');
    const after = await run(other);
    if (status === 403) { assert.equal(after.status, 'complete'); assert.equal(other.guild.channels.cache.size, 16); }
    else { assert.equal(after.code, 'CHANNEL_CREATE_UNCERTAIN'); assert.equal(attempts, 1); }
  }
});

test('legacy partial layout remains compatible while inconsistent pending-create metadata fails closed', async t => {
  const legacy = await environment(t);
  const parent = legacy.guild.addExisting({ name: LAYOUT[0].name, type: ChannelType.GuildCategory });
  await fs.writeFile(path.join(legacy.dataDir, 'server-layout.json'), JSON.stringify({ schema: 1, guildId: GUILD_ID,
    categoryIds: { start: parent.id }, channelIds: {}, completedVersion: null }));
  assert.equal((await run(legacy)).status, 'complete');
  assert.equal(legacy.guild.channels.cache.size, 16);
  for (const invalid of ['unknown-key', 'wrong-parent', 'already-bound']) {
    const env = await environment(t); const state = { schema: 1, guildId: GUILD_ID,
      categoryIds: { start: '200000000000000001' }, channelIds: {}, completedVersion: null,
      pendingCreate: { kind: 'channel', key: 'welcome', parentId: '200000000000000001' } };
    if (invalid === 'unknown-key') state.pendingCreate.key = 'other';
    if (invalid === 'wrong-parent') state.pendingCreate.parentId = '200000000000000002';
    if (invalid === 'already-bound') state.channelIds.welcome = '200000000000000003';
    const file = path.join(env.dataDir, 'server-layout.json'); const bytes = JSON.stringify(state);
    await fs.writeFile(file, bytes);
    assert.equal((await run(env)).code, 'STATE_INVALID', invalid);
    assert.equal(env.guild.mutations.length, 0, invalid);
    assert.equal(await fs.readFile(file, 'utf8'), bytes, invalid);
  }
});

test('actual SDK fresh role definitions stop setup when an existing channel is no longer public', async t => {
  const env = await environment(t); const client = new Client({ intents: [] });
  const botRoleId = '310000000000000001'; const generalId = '200000000000000001';
  client.user = client.users._add({ id: BOT_ID, bot: true, username: 'Pet Crackers', discriminator: '0', avatar: null });
  let visible = true;
  const roles = () => [
    { id: GUILD_ID, name: '@everyone', permissions: String(visible ? memberPermissions.bitfield : memberPermissions.bitfield & ~P.ViewChannel), position: 0, managed: false },
    { id: botRoleId, name: 'Bot', permissions: String(botPermissions.bitfield), position: 1, managed: true },
  ];
  const guild = client.guilds._add({ id: GUILD_ID, name: 'Pet Crackers', owner_id: '300000000000000099',
    roles: roles(), channels: [], emojis: [], features: [], members: [], unavailable: false,
    verification_level: 0, explicit_content_filter: 0, default_message_notifications: 0 });
  const requested = [];
  client.rest.get = async route => {
    requested.push(route);
    if (route === '/guilds/' + GUILD_ID + '/roles') return roles();
    if (route === '/guilds/' + GUILD_ID + '/members/' + BOT_ID) return {
      user: { id: BOT_ID, bot: true, username: 'Pet Crackers', discriminator: '0', avatar: null },
      roles: [botRoleId], joined_at: '2026-01-01T00:00:00Z', deaf: false, mute: false,
    };
    if (route === '/guilds/' + GUILD_ID + '/channels') return [
      { id: generalId, guild_id: GUILD_ID, type: ChannelType.GuildText, name: 'general', parent_id: null, permission_overwrites: [], position: 0 },
    ];
    assert.fail('Unexpected read: ' + route);
  };
  client.rest.post = client.rest.patch = async () => assert.fail('Private channel preflight must stop every setup mutation.');
  visible = false; env.guild = guild; env.client = client;
  assert.equal(guild.roles.everyone.permissions.has(P.ViewChannel), true, 'The gateway cache still has the old public grant.');
  assert.equal((await run(env)).code, 'PRIVATE_CHANNEL_CONFLICT');
  assert.deepEqual(requested, ['/guilds/' + GUILD_ID + '/roles', '/guilds/' + GUILD_ID + '/members/' + BOT_ID, '/guilds/' + GUILD_ID + '/channels']);
  assert.equal(guild.roles.everyone.permissions.has(P.ViewChannel), false);
  assert.equal(guild.channels.cache.get(generalId).name, 'general');
});

test('incomplete or stale role-definition evidence cannot authorize channel setup', async t => {
  for (const invalid of ['null', 'missing-everyone', 'foreign-role', 'wrong-key', 'missing-bot-role', 'stale-cache', 'missing-membership', 'unknown-member-role']) {
    const env = await environment(t); const roles = new Collection(env.guild.roles.cache); const botRole = roles.get(env.guild.members.me._roles[0]);
    if (invalid === 'missing-everyone') roles.delete(GUILD_ID);
    if (invalid === 'foreign-role') roles.set(botRole.id, { ...botRole, guild: { id: '100000000000000002' } });
    if (invalid === 'wrong-key') { roles.delete(botRole.id); roles.set('310000000000000099', botRole); }
    if (invalid === 'missing-bot-role') roles.delete(botRole.id);
    if (invalid === 'stale-cache') roles.set(GUILD_ID, { ...roles.get(GUILD_ID), permissions: new PermissionsBitField() });
    if (invalid === 'missing-membership') delete env.guild.members.me._roles;
    if (invalid === 'unknown-member-role') env.guild.members.me._roles = ['310000000000000099'];
    env.guild.roles.fetch = async () => invalid === 'null' ? null : roles;
    assert.equal((await run(env)).code, 'ROLE_STATE_UNCERTAIN', invalid);
    assert.equal(env.guild.mutations.length, 0, invalid);
  }
});

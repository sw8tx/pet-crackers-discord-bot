'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Collection, ChannelType, PermissionFlagsBits: P, PermissionsBitField } = require('../bot/node_modules/discord.js');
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
      id: channelId, guild, name: options.name, type: options.type,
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

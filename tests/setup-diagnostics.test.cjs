'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { Client, Collection, ChannelType, GatewayIntentBits, PermissionFlagsBits: P, PermissionsBitField } = require('../bot/node_modules/discord.js');
const { inspectSetup, SETUP_TIMEOUT_MS, SETUP_ISSUE_TEXT } = require('../bot/setup-diagnostics.cjs');
const { LAYOUT, LAYOUT_VERSION } = require('../bot/layout-state.cjs');
const { LEVEL_ROLES, LEVEL_ROLES_VERSION } = require('../bot/level-roles.cjs');
const manifest = require('../bot/emoji-manifest.json');

const GUILD = '100000000000000001';
const BOT = '200000000000000001';
const BOT_ROLE = '300000000000000001';
const OWNER = '400000000000000001';
const CLOCK = Date.parse('2026-12-08T06:00:00.000Z');
const files = ['server-layout.json', 'level-roles.json', 'emoji-import.json'];
const user = { id: BOT, username: 'SyntheticBot', discriminator: '0001', bot: true, avatar: null };

async function environment(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-setup-diagnostics-'));
  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  client.user = client.users._add(user);
  const roleData = [
    { id: GUILD, name: '@everyone', permissions: String(P.ViewChannel | P.ReadMessageHistory), position: 0, managed: false, color: 0 },
    { id: BOT_ROLE, name: 'Private bot role name', permissions: String(P.ManageRoles | P.ManageChannels | P.ViewChannel), position: 20, managed: false, color: 0 },
    ...LEVEL_ROLES.map((spec, index) => ({ id: String(310000000000000001n + BigInt(index)), name: spec.name,
      permissions: '0', position: index + 1, managed: false, color: spec.color })),
  ];
  const guild = client.guilds._add({ id: GUILD, name: 'Private server title', unavailable: false, owner_id: OWNER,
    roles: roleData, emojis: [], channels: [], features: [], member_count: 2 });
  const me = guild.members._add({ user, roles: [BOT_ROLE], joined_at: new Date(CLOCK).toISOString() });
  const layout = { schema: 1, guildId: GUILD, categoryIds: {}, channelIds: {}, completedVersion: LAYOUT_VERSION, pendingCreate: null };
  let nextId = 500000000000000000n;
  const addChannel = data => client.channels._add({ id: String(++nextId), guild_id: GUILD, name: 'Unspecified channel',
    type: ChannelType.GuildText, parent_id: null, position: 0, permission_overwrites: [], ...data }, guild);
  for (const category of LAYOUT) {
    const parent = addChannel({ name: category.name, type: ChannelType.GuildCategory });
    layout.categoryIds[category.key] = parent.id;
    for (const spec of category.channels) {
      const channel = addChannel({ name: spec.name, type: spec.type, parent_id: parent.id });
      layout.channelIds[spec.key] = channel.id;
    }
  }
  const roleState = { schema: 1, version: LEVEL_ROLES_VERSION, guildId: GUILD,
    roleIds: Object.fromEntries(LEVEL_ROLES.map((spec, index) => [spec.level, roleData[index + 2].id])),
    completedVersion: LEVEL_ROLES_VERSION, pendingCreate: null };
  const emojiState = { schema: 1, version: manifest.version, guildId: GUILD, items: {}, completedVersion: manifest.version, pendingCreate: null };
  for (const [index, spec] of manifest.emojis.entries()) {
    const id = String(600000000000000001n + BigInt(index));
    guild.emojis._add({ id, name: spec.name, animated: false, managed: false, available: true, roles: [], user });
    emojiState.items[spec.name] = { id, sha256: spec.sha256 };
  }
  await Promise.all([[files[0], layout], [files[1], roleState], [files[2], emojiState]]
    .map(([name, value]) => fs.writeFile(path.join(dir, name), JSON.stringify(value))));
  const calls = [];
  const roles = new Collection(guild.roles.cache);
  const channels = new Collection(guild.channels.cache);
  const emojis = new Collection(guild.emojis.cache);
  guild.roles.fetch = async (...args) => { calls.push('roles'); assert.equal(args.length, 0); return new Collection(roles); };
  guild.members.fetchMe = async options => { calls.push('me'); assert.deepEqual(options, { force: true }); return me; };
  guild.channels.fetch = async (...args) => { calls.push('channels'); assert.equal(args.length, 0); return new Collection(channels); };
  guild.emojis.fetch = async (...args) => { calls.push('emojis'); assert.equal(args.length, 0); return new Collection(emojis); };
  guild.members.fetch = () => { assert.fail('Setup diagnostics may not list or fetch other members.'); };
  for (const manager of [guild.roles, guild.channels, guild.emojis]) for (const method of ['create', 'edit', 'delete']) {
    manager[method] = () => { assert.fail('Setup diagnostics may not mutate Discord.'); };
  }
  client.rest.get = client.rest.post = client.rest.put = client.rest.patch = client.rest.delete = () => { assert.fail('Unexpected Discord request.'); };
  t.after(async () => { await client.destroy(); await fs.rm(dir, { recursive: true, force: true }); });
  return { dir, client, guild, me, layout, roleState, emojiState, roles, channels, emojis, calls, addChannel,
    context: { guild, botId: BOT },
    run(options = {}) { return inspectSetup(client, dir, { guild, botId: BOT }, { now: () => CLOCK, ...options }); },
    save(name, value) { return fs.writeFile(path.join(dir, name), JSON.stringify(value)); },
  };
}
const codes = row => row.issues.map(item => item.code);
async function savedBytes(env) { return Promise.all(files.map(name => fs.readFile(path.join(env.dir, name), 'utf8'))); }
function safeOutput(value) {
  const text = JSON.stringify(value);
  for (const secret of [GUILD, BOT, BOT_ROLE, OWNER, 'Private server title', 'Private bot role name', 'private-ticket-content', 'private-api-error']) {
    assert.equal(text.includes(secret), false, secret);
  }
  for (const row of [value.layout, value.roles, value.emojis]) {
    assert.deepEqual(Object.keys(row).sort(), ['expected', 'issues', 'present', 'ready', 'saved', 'state']);
    for (const item of row.issues) {
      assert.ok(Object.hasOwn(SETUP_ISSUE_TEXT, item.code));
      assert.ok(item.count === undefined || Number.isSafeInteger(item.count) && item.count > 0 && item.count <= row.expected);
    }
  }
}

test('real SDK setup snapshots report exact saved resources without changing state or Discord', async t => {
  const env = await environment(t); const before = await savedBytes(env);
  await fs.mkdir(path.join(env.dir, 'support-records'));
  await fs.writeFile(path.join(env.dir, 'support-records', 'private.json'), 'private-ticket-content');
  const result = await env.run();
  assert.equal(result.state, 'complete'); assert.equal(result.checkedAt, new Date(CLOCK).toISOString());
  for (const [key, expected] of [['layout', 16], ['roles', 7], ['emojis', 25]]) {
    assert.deepEqual(result[key], { state: 'verified', expected, saved: expected, present: expected, ready: expected, issues: [] });
  }
  assert.deepEqual(env.calls, ['roles', 'me', 'channels', 'emojis']);
  assert.deepEqual(await savedBytes(env), before); safeOutput(result);
  assert.equal(await fs.readFile(path.join(env.dir, 'support-records', 'private.json'), 'utf8'), 'private-ticket-content');
});

test('manual channel, role and emoji changes are reported only as fixed counts and never restored', async t => {
  const env = await environment(t); const before = await savedBytes(env);
  env.channels.get(env.layout.channelIds.general).name = 'Private renamed channel';
  env.channels.get(env.layout.channelIds.rules).parentId = env.layout.categoryIds.game;
  const unavailableChannel = env.layout.channelIds.hangout; env.channels.delete(unavailableChannel);
  env.roles.get(env.roleState.roleIds[5]).name = 'Private renamed role';
  env.roles.delete(env.roleState.roleIds[10]);
  env.emojis.get(env.emojiState.items.pc_paw.id).name = 'private_renamed_emoji';
  env.emojis.delete(env.emojiState.items.pc_star.id);
  const result = await env.run();
  assert.equal(result.layout.state, 'attention'); assert.equal(result.layout.present, 15);
  assert.deepEqual(codes(result.layout), ['saved_unavailable', 'name_differs', 'parent_differs']);
  assert.equal(result.roles.state, 'attention'); assert.equal(result.roles.present, 6);
  assert.deepEqual(codes(result.roles), ['saved_unavailable', 'name_differs']);
  assert.equal(result.emojis.state, 'attention'); assert.equal(result.emojis.present, 24);
  assert.deepEqual(codes(result.emojis), ['saved_unavailable', 'name_differs']);
  assert.deepEqual(await savedBytes(env), before); safeOutput(result);
  const text = JSON.stringify(result); assert.equal(text.includes('Private renamed'), false); assert.equal(text.includes('private_renamed'), false);
});

test('role permission, hierarchy and private channel overrides are detected from current SDK objects', async t => {
  const env = await environment(t);
  env.roles.get(env.roleState.roleIds[1]).permissions = new PermissionsBitField(P.ManageGuild);
  env.roles.get(env.roleState.roleIds[5]).managed = true;
  env.roles.get(env.roleState.roleIds[10]).rawPosition = 30;
  const privateChannel = env.addChannel({ name: 'private-ticket-content', permission_overwrites: [
    { id: GUILD, type: 0, allow: '0', deny: String(P.ViewChannel) },
    { id: env.roleState.roleIds[25], type: 0, allow: String(P.ViewChannel), deny: '0' },
    { id: env.roleState.roleIds[50], type: 0, allow: '0', deny: String(P.SendMessages) },
  ] });
  env.channels.set(privateChannel.id, privateChannel);
  const result = await env.run();
  assert.equal(result.roles.state, 'attention'); assert.equal(result.roles.present, 7); assert.equal(result.roles.ready, 2);
  assert.deepEqual(codes(result.roles), ['role_permissions', 'role_managed', 'role_hierarchy', 'role_overwrites']);
  assert.equal(result.roles.issues.find(item => item.code === 'role_overwrites').count, 2);
  assert.equal(privateChannel.permissionOverwrites.cache.size, 3); safeOutput(result);
});

test('invalid or missing root binding yields unavailable checks without any Discord request or repair', async t => {
  for (const value of [null, { schema: 1, guildId: GUILD, categoryIds: {}, channelIds: {}, completedVersion: LAYOUT_VERSION },
    { schema: 1, guildId: GUILD, categoryIds: {}, channelIds: { arbitrary: '900000000000000001' }, completedVersion: null }]) {
    const env = await environment(t);
    await env.save(files[0], value); const before = await savedBytes(env);
    const result = await env.run();
    assert.equal(result.state, 'unavailable'); assert.deepEqual(codes(result.layout), ['state_invalid']);
    assert.deepEqual(codes(result.roles), ['binding_unavailable']); assert.deepEqual(codes(result.emojis), ['binding_unavailable']);
    assert.deepEqual(env.calls, []); assert.deepEqual(await savedBytes(env), before); safeOutput(result);
  }
  const env = await environment(t); await fs.unlink(path.join(env.dir, files[0]));
  const result = await env.run();
  assert.deepEqual(codes(result.layout), ['state_missing']); assert.deepEqual(env.calls, []);
  assert.equal(await fs.stat(path.join(env.dir, files[0])).catch(() => null), null); safeOutput(result);
});

test('inspection reads only the three setup files and performs no local writes', async t => {
  const env = await environment(t); const before = await savedBytes(env);
  const permitted = new Set(files.map(name => path.join(env.dir, name)));
  const readFile = fs.readFile; const stat = fs.stat;
  const hooks = [
    t.mock.method(fs, 'readFile', (filename, ...args) => { assert.ok(permitted.has(filename)); return readFile(filename, ...args); }),
    t.mock.method(fs, 'stat', (filename, ...args) => { assert.ok(permitted.has(filename)); return stat(filename, ...args); }),
    ...['writeFile', 'mkdir', 'rename', 'unlink', 'rm', 'readdir'].map(method => t.mock.method(fs, method, () => { assert.fail('Unexpected setup filesystem operation: ' + method); })),
  ];
  let result;
  try { result = await env.run(); }
  finally { for (const hook of hooks) hook.mock.restore(); }
  assert.equal(result.state, 'complete'); assert.deepEqual(await savedBytes(env), before); safeOutput(result);
});

test('incomplete saved setup reports only the saved resources and never adopts same-name extras', async t => {
  const env = await environment(t);
  env.layout.completedVersion = null;
  env.layout.channelIds = { rules: env.layout.channelIds.rules };
  env.layout.categoryIds = { start: env.layout.categoryIds.start };
  env.roleState.completedVersion = null;
  env.roleState.roleIds = { 1: env.roleState.roleIds[1] };
  env.emojiState.completedVersion = null;
  env.emojiState.items = { pc_paw: env.emojiState.items.pc_paw };
  await Promise.all([[files[0], env.layout], [files[1], env.roleState], [files[2], env.emojiState]].map(([name, value]) => env.save(name, value)));
  const before = await savedBytes(env); const result = await env.run();
  assert.equal(result.state, 'complete');
  for (const [key, saved] of [['layout', 2], ['roles', 1], ['emojis', 1]]) {
    assert.equal(result[key].state, 'incomplete'); assert.equal(result[key].saved, saved);
    assert.equal(result[key].present, saved); assert.equal(result[key].ready, saved);
    assert.deepEqual(codes(result[key]), ['setup_incomplete']);
  }
  assert.deepEqual(await savedBytes(env), before); safeOutput(result);
});

test('corrupt or foreign role and emoji state never causes guessed setup or misleading live counts', async t => {
  const env = await environment(t);
  env.roleState.roleIds[1] = GUILD;
  env.emojiState.guildId = '900000000000000001';
  await env.save(files[1], env.roleState); await env.save(files[2], env.emojiState);
  const before = await savedBytes(env); const result = await env.run();
  assert.equal(result.state, 'partial'); assert.equal(result.layout.state, 'verified');
  assert.deepEqual(codes(result.roles), ['state_invalid']); assert.equal(result.roles.saved, null); assert.equal(result.roles.present, null);
  assert.deepEqual(codes(result.emojis), ['binding_mismatch']); assert.equal(result.emojis.saved, null); assert.equal(result.emojis.present, null);
  assert.deepEqual(env.calls, ['roles', 'channels']); assert.deepEqual(await savedBytes(env), before); safeOutput(result);
});

test('read failures preserve unknown results and do not infer missing resources from gateway cache', async t => {
  const env = await environment(t);
  env.guild.roles.fetch = async () => { env.calls.push('roles'); throw Object.assign(new Error('private-api-error'), { status: 403 }); };
  env.guild.channels.fetch = async () => { env.calls.push('channels'); throw new Error('private-api-error'); };
  const result = await env.run();
  assert.equal(result.state, 'partial'); assert.equal(result.emojis.state, 'verified');
  for (const row of [result.layout, result.roles]) {
    assert.equal(row.state, 'unavailable'); assert.equal(row.present, null); assert.equal(row.ready, null);
    assert.equal(codes(row).includes('saved_unavailable'), false);
    assert.ok(codes(row).includes('permission_missing'));
  }
  assert.deepEqual(env.calls, ['roles', 'channels', 'emojis']); safeOutput(result);
});

test('one shared deadline stops further requests and ignores the eventual late response', async t => {
  const env = await environment(t); let release;
  env.guild.roles.fetch = () => { env.calls.push('roles'); return new Promise(resolve => { release = resolve; }); };
  const started = Date.now(); const result = await env.run({ timeoutMs: 25 });
  assert.ok(Date.now() - started < 1000, 'A hung read must not own an unbounded diagnostic request.');
  assert.equal(SETUP_TIMEOUT_MS, 6000); assert.equal(result.state, 'unavailable');
  for (const row of [result.layout, result.roles, result.emojis]) assert.ok(codes(row).includes('deadline'));
  assert.deepEqual(env.calls, ['roles']);
  const snapshot = JSON.stringify(result); release(new Collection(env.roles));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(JSON.stringify(result), snapshot); assert.deepEqual(env.calls, ['roles']); safeOutput(result);
});

test('real SDK emoji restrictions remain visible when their role is absent from the role cache', async t => {
  const env = await environment(t);
  const restricted = env.emojis.get(env.emojiState.items.pc_paw.id);
  restricted._roles = ['900000000000000001'];
  assert.equal(restricted.roles.cache.size, 0, 'The SDK cache alone hides this restriction.');
  env.emojis.get(env.emojiState.items.pc_star.id).available = false;
  env.emojis.get(env.emojiState.items.pc_heart.id).managed = true;
  const result = await env.run();
  assert.equal(result.emojis.state, 'attention'); assert.equal(result.emojis.ready, 22);
  assert.deepEqual(codes(result.emojis), ['emoji_unavailable', 'emoji_restricted', 'emoji_modified']); safeOutput(result);
});

test('malformed, incomplete or oversized server responses remain unknown instead of reporting deletion', async t => {
  for (const kind of ['roles', 'channels', 'emojis']) {
    const env = await environment(t);
    env.guild[kind].fetch = async () => {
      env.calls.push(kind);
      if (kind === 'roles') return new Collection([...env.roles].filter(([id]) => id !== GUILD));
      if (kind === 'channels') return new Collection([['900000000000000001', env.channels.values().next().value]]);
      return { size: 1001, entries() { assert.fail('Oversized results must not be iterated.'); }, get() {}, has() {} };
    };
    const result = await env.run();
    const row = result[kind === 'channels' ? 'layout' : kind];
    assert.equal(row.state, 'unavailable'); assert.ok(codes(row).includes('snapshot_unavailable'));
    assert.equal(codes(row).includes('saved_unavailable'), false); safeOutput(result);
  }
});

test('current role-cache disagreement cannot report assignable level roles', async t => {
  const env = await environment(t);
  const target = env.roles.get(env.roleState.roleIds[1]);
  const fetchChannels = env.guild.channels.fetch;
  env.guild.channels.fetch = async (...args) => {
    const channels = await fetchChannels(...args);
    env.guild.roles.cache.set(target.id, { ...target, permissions: new PermissionsBitField(P.ManageGuild) });
    return channels;
  };
  const result = await env.run();
  assert.equal(result.roles.state, 'unavailable'); assert.equal(result.roles.ready, null);
  assert.ok(codes(result.roles).includes('snapshot_unavailable')); safeOutput(result);
});

test('private saved destinations, changed channel types and missing Manage Roles get concrete diagnoses', async t => {
  const env = await environment(t);
  const rules = env.channels.get(env.layout.channelIds.rules);
  rules._patch({ id: rules.id, permission_overwrites: [{ id: GUILD, type: 0, allow: '0', deny: String(P.ViewChannel) }] });
  env.channels.get(env.layout.channelIds.updates).type = ChannelType.GuildVoice;
  env.roles.get(BOT_ROLE).permissions = new PermissionsBitField(P.ViewChannel);
  const result = await env.run();
  assert.equal(result.layout.state, 'attention'); assert.equal(result.layout.ready, 14);
  assert.deepEqual(codes(result.layout), ['type_differs', 'private_channel']);
  assert.equal(result.roles.state, 'attention'); assert.equal(result.roles.ready, 0);
  assert.deepEqual(codes(result.roles), ['bot_cannot_manage_roles']); safeOutput(result);
});

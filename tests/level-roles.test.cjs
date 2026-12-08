'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Client, Collection, PermissionsBitField, PermissionFlagsBits: P } = require('../bot/node_modules/discord.js');
const { LEVEL_ROLES_VERSION, LEVEL_ROLES, provisionLevelRoles } = require('../bot/level-roles.cjs');

const GUILD_ID = '100000000000000001';
const OTHER_GUILD_ID = '100000000000000002';
const BOT_ID = '300000000000000001';
const EXPECTED_LEVELS = [1, 5, 10, 25, 50, 75, 100];
const EXPECTED_NAMES = EXPECTED_LEVELS.map(level => 'Level ' + level);
const COLORS = new Map([
  ['Level 1', 0xA3E5D1], ['Level 5', 0x8DDFF2], ['Level 10', 0x8EB2FF],
  ['Level 25', 0xB392F0], ['Level 50', 0xD6A0E8], ['Level 75', 0xF3C87A], ['Level 100', 0xF09FAE],
]);

function makeGuild(id = GUILD_ID) {
  const authoritative = new Collection();
  const cache = new Collection();
  let nextId = 400000000000000000n;
  const guild = { id, available: true, mutations: [], forbiddenCalls: [], fetchCount: 0 };
  function forbidden(method) {
    guild.forbiddenCalls.push(method);
    throw new Error('Role setup must not call ' + method);
  }
  const highest = { id: '300000000000000099', position: 100, comparePositionTo: role => 100 - role.position };
  const me = {
    id: BOT_ID, permissions: new PermissionsBitField([P.ManageRoles]),
    roles: { highest, add: () => forbidden('member.roles.add'), set: () => forbidden('member.roles.set'), remove: () => forbidden('member.roles.remove') },
  };
  guild.members = {
    me, fetchMe: async () => me,
    addRole: () => forbidden('members.addRole'),
    fetch: () => forbidden('members.fetch'),
  };
  guild.addExisting = (options = {}) => {
    const color = options.color ?? options.colors?.primaryColor ?? 0;
    const role = {
      id: options.id || (++nextId).toString(), guild, name: options.name,
      permissions: new PermissionsBitField(options.permissions ?? 0n),
      color, colors: { primaryColor: color, secondaryColor: null, tertiaryColor: null },
      hoist: options.hoist ?? false, mentionable: options.mentionable ?? false,
      managed: options.managed ?? false, tags: options.tags ?? null,
      position: options.position ?? 1, editable: options.editable ?? true,
      edit: () => forbidden('role.edit'), delete: () => forbidden('role.delete'),
      setPermissions: () => forbidden('role.setPermissions'), setPosition: () => forbidden('role.setPosition'),
      setColor: () => forbidden('role.setColor'),
    };
    authoritative.set(role.id, role);
    cache.set(role.id, role);
    return role;
  };
  const everyone = guild.addExisting({ id, name: '@everyone', permissions: P.ViewChannel, position: 0, editable: false });
  guild.roles = {
    cache, everyone,
    async fetch() {
      guild.fetchCount++;
      if (guild.fetchError) throw guild.fetchError;
      if (Object.hasOwn(guild, 'malformedFetch')) return guild.malformedFetch;
      cache.clear();
      for (const [roleId, role] of authoritative) cache.set(roleId, role);
      return new Collection(authoritative);
    },
    async create(options) {
      await guild.beforeMutation?.();
      assert.ok(EXPECTED_NAMES.includes(options.name), 'Create only the seven requested role names.');
      assert.equal(new PermissionsBitField(options.permissions).bitfield, 0n, 'Level roles must not grant any permissions.');
      assert.equal(options.mentionable, false);
      assert.equal(options.hoist, false);
      assert.equal(options.colors?.primaryColor, COLORS.get(options.name));
      assert.equal(options.position, undefined, 'Role setup must not reorder the existing server hierarchy.');
      guild.mutations.push({ method: 'create', options });
      if (guild.failNextCreate) {
        const error = guild.failNextCreate;
        guild.failNextCreate = null;
        throw error;
      }
      const role = guild.addExisting(options);
      await guild.afterCreate?.(role);
      if (guild.loseResponseOnce) {
        guild.loseResponseOnce = false;
        cache.delete(role.id);
        throw Object.assign(new Error('Lost response after Discord created the role.'), { code: 'ECONNRESET' });
      }
      return role;
    },
    edit: () => forbidden('roles.edit'), delete: () => forbidden('roles.delete'),
    setPosition: () => forbidden('roles.setPosition'), setPositions: () => forbidden('roles.setPositions'),
  };
  guild.authoritative = authoritative;
  return guild;
}

function makeClient(guilds) {
  const client = { user: { id: BOT_ID }, guilds: { cache: new Collection(guilds.map(guild => [guild.id, guild])) } };
  for (const guild of guilds) guild.client = client;
  return client;
}
async function writeLayout(env, changes = {}) {
  await fs.writeFile(path.join(env.dataDir, 'server-layout.json'), JSON.stringify({
    schema: 1, guildId: GUILD_ID, categoryIds: {}, channelIds: {}, completedVersion: null, ...changes,
  }));
}
async function environment(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pet-crackers-level-roles-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const guild = makeGuild();
  const env = { dataDir, guild, client: makeClient([guild]) };
  await writeLayout(env);
  return env;
}
const run = env => provisionLevelRoles(env.client, { dataDir: env.dataDir });
const statePath = env => path.join(env.dataDir, 'level-roles.json');
const readState = env => fs.readFile(statePath(env), 'utf8').then(JSON.parse);
const requestedRoles = guild => [...guild.authoritative.values()].filter(role => EXPECTED_NAMES.includes(role.name));

test('creates exactly the seven requested harmless roles and persists their guild binding before creation', async t => {
  assert.deepEqual(LEVEL_ROLES.map(role => role.level), EXPECTED_LEVELS);
  assert.deepEqual(LEVEL_ROLES.map(role => role.name), EXPECTED_NAMES);
  const env = await environment(t);
  let savedChecks = 0;
  env.guild.beforeMutation = async () => {
    const state = await readState(env);
    assert.equal(state.guildId, GUILD_ID);
    assert.equal(state.version, LEVEL_ROLES_VERSION);
    assert.equal(Object.keys(state.roleIds).length, savedChecks, 'Persist each successful role before creating the next one.');
    assert.equal(state.pendingCreate, String([...EXPECTED_LEVELS].reverse()[savedChecks]), 'Persist this exact creation intent before POST.');
    savedChecks++;
  };
  const result = await run(env);
  assert.equal(result.status, 'complete');
  assert.equal(result.created, 7);
  assert.equal(result.total, 7);
  assert.equal(savedChecks, 7);
  assert.deepEqual(env.guild.mutations.map(item => item.options.name), [...EXPECTED_NAMES].reverse());
  assert.deepEqual(requestedRoles(env.guild).map(role => role.name).sort(), [...EXPECTED_NAMES].sort());
  assert.ok(requestedRoles(env.guild).every(role => role.permissions.bitfield === 0n && !role.hoist && !role.mentionable));
  assert.deepEqual(env.guild.forbiddenCalls, []);
  const state = await readState(env);
  assert.equal(state.completedVersion, LEVEL_ROLES_VERSION);
  assert.deepEqual(Object.keys(state.roleIds).sort(), EXPECTED_LEVELS.map(String).sort());
  assert.equal(new Set(Object.values(state.roleIds)).size, 7);
  const status = JSON.parse(await fs.readFile(path.join(env.dataDir, 'level-roles-status.json'), 'utf8'));
  assert.equal(status.status, 'complete');
});

test('uses only the saved layout guild even while its channel setup is incomplete', async t => {
  const env = await environment(t);
  const other = makeGuild(OTHER_GUILD_ID);
  env.client = makeClient([other, env.guild]);
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.mutations.length, 7);
  assert.equal(other.mutations.length, 0);
  assert.equal((await readState(env)).guildId, GUILD_ID);
});

test('damaged root layout bindings cannot authorize role setup or rewrite saved state', async t => {
  for (const changes of [
    { completedVersion: 'unknown-layout' },
    { completedVersion: 'pet-crackers-layout-1' },
    { channelIds: { arbitrary: '200000000000000001' } },
    { categoryIds: { start: '200000000000000001' }, channelIds: { welcome: '200000000000000001' } },
    { pendingCreate: { kind: 'channel', key: 'welcome', parentId: '200000000000000001' } },
  ]) {
    const env = await environment(t);
    await writeLayout(env, changes);
    const file = path.join(env.dataDir, 'server-layout.json');
    const original = await fs.readFile(file, 'utf8');
    assert.equal((await run(env)).code, 'STATE_INVALID');
    assert.equal(env.guild.mutations.length, 0);
    assert.equal(await fs.readFile(file, 'utf8'), original);
    await assert.rejects(fs.access(statePath(env)), { code: 'ENOENT' });
  }
});

test('missing layout binding, unavailable saved guild, and missing Manage Roles permission cause no creations', async t => {
  const env = await environment(t);
  await fs.rm(path.join(env.dataDir, 'server-layout.json'));
  assert.equal((await run(env)).code, 'LAYOUT_PENDING');
  await writeLayout(env, { guildId: OTHER_GUILD_ID });
  assert.equal((await run(env)).code, 'SAVED_GUILD_UNAVAILABLE');
  await writeLayout(env);
  env.guild.members.me.permissions = new PermissionsBitField([P.ManageGuild, P.ManageChannels]);
  assert.equal((await run(env)).code, 'MISSING_PERMISSIONS');
  assert.equal(env.guild.mutations.length, 0);
  assert.deepEqual(env.guild.forbiddenCalls, []);
});

test('real SDK setup sees a newly granted Manage Roles permission before deciding whether it can recover', async t => {
  const env = await environment(t); const client = new Client({ intents: [] });
  const botRoleId = '310000000000000001'; let sequence = 400000000000000000n;
  client.user = client.users._add({ id: BOT_ID, bot: true, username: 'Pet Crackers', discriminator: '0', avatar: null });
  const definitions = new Map([
    [GUILD_ID, { id: GUILD_ID, name: '@everyone', permissions: '0', position: 0, managed: false }],
    [botRoleId, { id: botRoleId, name: 'Bot', permissions: '0', position: 10, managed: true }],
  ]);
  const guild = client.guilds._add({ id: GUILD_ID, name: 'Pet Crackers', owner_id: '300000000000000099',
    roles: [...definitions.values()], channels: [], emojis: [], features: [], members: [], unavailable: false,
    verification_level: 0, explicit_content_filter: 0, default_message_notifications: 0 });
  const requests = []; let creates = 0;
  client.rest.get = async route => {
    requests.push(route);
    if (route === '/guilds/' + GUILD_ID + '/roles') return [...definitions.values()].map(role => ({ ...role }));
    if (route === '/guilds/' + GUILD_ID + '/members/' + BOT_ID) return {
      user: { id: BOT_ID, bot: true, username: 'Pet Crackers', discriminator: '0', avatar: null },
      roles: [botRoleId], joined_at: '2026-01-01T00:00:00Z', deaf: false, mute: false,
    };
    assert.fail('Unexpected read: ' + route);
  };
  client.rest.post = async (route, { body }) => {
    assert.equal(route, '/guilds/' + GUILD_ID + '/roles'); creates++;
    const role = { ...body, id: (++sequence).toString(), permissions: '0', managed: false, position: 1 };
    definitions.set(role.id, role); return role;
  };
  definitions.set(botRoleId, { ...definitions.get(botRoleId), permissions: String(P.ManageRoles) });
  assert.equal(guild.roles.cache.get(botRoleId).permissions.has(P.ManageRoles), false);
  env.client = client; env.guild = guild;
  assert.equal((await run(env)).status, 'complete');
  assert.equal(creates, 7);
  assert.equal(requests[0], '/guilds/' + GUILD_ID + '/roles', 'Refresh definitions before SDK member permission getters.');
  const before = requests.length;
  definitions.set(botRoleId, { ...definitions.get(botRoleId), permissions: '0' });
  assert.equal((await run(env)).alreadyComplete, true);
  assert.equal(requests.length, before, 'Completed setup still preserves later manual changes without another role check.');
});

test('reuses unique harmless exact-name roles unchanged and never touches unrelated roles or members', async t => {
  const env = await environment(t);
  const originals = EXPECTED_NAMES.map((name, index) => env.guild.addExisting({
    name, color: 0x112230 + index, hoist: index === 0, mentionable: index === 1,
  }));
  const moderator = env.guild.addExisting({ name: 'Moderator', permissions: P.ManageMessages, color: 0xff0000, hoist: true });
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.mutations.length, 0);
  assert.deepEqual(env.guild.forbiddenCalls, []);
  const state = await readState(env);
  for (const [index, role] of originals.entries()) {
    assert.equal(state.roleIds[String(EXPECTED_LEVELS[index])], role.id);
    assert.equal(role.color, 0x112230 + index);
    assert.equal(role.name, EXPECTED_NAMES[index]);
    assert.equal(role.hoist, index === 0);
    assert.equal(role.mentionable, index === 1);
  }
  assert.equal(moderator.permissions.bitfield, P.ManageMessages);
  assert.equal(moderator.hoist, true);
});

test('ambiguous, managed, or privileged names block the whole role plan before any create', async t => {
  for (const kind of ['ambiguous', 'managed', 'permission']) {
    const env = await environment(t);
    const options = { name: 'Level 1' };
    if (kind === 'managed') options.managed = true;
    if (kind === 'permission') options.permissions = P.Administrator;
    const existing = env.guild.addExisting(options);
    if (kind === 'ambiguous') env.guild.addExisting({ name: existing.name });
    const result = await run(env);
    assert.equal(result.status, 'pending', kind);
    assert.equal(result.code, 'ROLE_NAME_CONFLICT', kind);
    assert.equal(env.guild.mutations.length, 0, 'Even a conflict at the final planned role must prevent earlier creates.');
    assert.equal(env.guild.authoritative.get(existing.id), existing);
    assert.deepEqual(env.guild.forbiddenCalls, []);
  }
});

test('a lost role-create response is reconciled from fresh server roles without duplicating that role', async t => {
  const env = await environment(t);
  env.guild.loseResponseOnce = true;
  assert.equal((await run(env)).status, 'pending');
  assert.equal(requestedRoles(env.guild).length, 1);
  assert.equal([...env.guild.roles.cache.values()].filter(role => EXPECTED_NAMES.includes(role.name)).length, 0);
  const lostRole = requestedRoles(env.guild)[0];
  env.client = makeClient([env.guild]);
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.mutations.length, 7);
  assert.equal(requestedRoles(env.guild).length, 7);
  assert.equal((await readState(env)).roleIds['100'], lostRole.id);
  assert.ok(env.guild.fetchCount >= 2);
});

test('a definitively rejected partial setup resumes from saved IDs and creates only the remaining roles', async t => {
  const env = await environment(t);
  let created = 0;
  env.guild.afterCreate = async () => {
    if (++created === 2) env.guild.failNextCreate = Object.assign(new Error('Discord rejected the request.'), { status: 403 });
  };
  assert.equal((await run(env)).status, 'pending');
  const partial = await readState(env);
  assert.equal(Object.keys(partial.roleIds).length, 2);
  assert.equal(partial.completedVersion, null);
  env.guild.afterCreate = null;
  env.client = makeClient([env.guild]);
  assert.equal((await run(env)).status, 'complete');
  const final = await readState(env);
  for (const [level, id] of Object.entries(partial.roleIds)) assert.equal(final.roleIds[level], id);
  assert.equal(requestedRoles(env.guild).length, 7);
  assert.equal(env.guild.mutations.length, 8, 'One rejected POST may be retried; successful roles must not be duplicated.');
});

test('a newly conflicting name discovered after one create stops later creates', async t => {
  const env = await environment(t);
  env.guild.afterCreate = async () => {
    env.guild.addExisting({ name: 'Level 1', permissions: P.ManageRoles });
    env.guild.afterCreate = null;
  };
  const result = await run(env);
  assert.equal(result.status, 'pending');
  assert.equal(result.code, 'ROLE_NAME_CONFLICT');
  assert.equal(env.guild.mutations.length, 1);
  assert.equal(Object.keys((await readState(env)).roleIds).length, 1);
});

test('a known role created while its intent is saved stops the unsent POST and is adopted only after a fresh read', async t => {
  const env = await environment(t); let manualRole;
  const rename = fs.rename;
  const stub = t.mock.method(fs, 'rename', async (source, destination) => {
    const result = await rename(source, destination);
    if (destination === statePath(env) && !manualRole && (await readState(env)).pendingCreate === '100') {
      manualRole = env.guild.addExisting({ name: 'Level 100', color: 0x112233 });
    }
    return result;
  });
  const first = await run(env); stub.mock.restore();
  assert.ok(manualRole);
  assert.equal(first.status, 'pending');
  assert.equal(env.guild.mutations.length, 0, 'A known new role must not be duplicated after the durable intent write.');
  assert.equal(first.code, 'ROLE_STATE_UNCERTAIN');
  assert.equal((await readState(env)).pendingCreate, null, 'Retire only this definitely unsent creation marker.');
  assert.equal((await readState(env)).roleIds['100'], undefined, 'Cache evidence never adopts a role on its own.');
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await readState(env)).roleIds['100'], manualRole.id);
  assert.equal(manualRole.color, 0x112233);
  assert.equal(env.guild.mutations.length, 6);
  assert.equal(requestedRoles(env.guild).length, 7);
});

test('real SDK role-create and permission events during the marker write invalidate only unsent work', async t => {
  for (const change of ['new-role', 'permission']) {
    const env = await environment(t); const client = new Client({ intents: [] });
    const botRoleId = '310000000000000001'; let sequence = 400000000000000010n;
    client.user = client.users._add({ id: BOT_ID, bot: true, username: 'Pet Crackers', discriminator: '0', avatar: null });
    const definitions = new Map([
      [GUILD_ID, { id: GUILD_ID, name: '@everyone', permissions: '0', position: 0, managed: false }],
      [botRoleId, { id: botRoleId, name: 'Bot', permissions: String(P.ManageRoles), position: 10, managed: true }],
    ]);
    const guild = client.guilds._add({ id: GUILD_ID, name: 'Pet Crackers', owner_id: '300000000000000099',
      roles: [...definitions.values()], channels: [], emojis: [], features: [], members: [], unavailable: false,
      verification_level: 0, explicit_content_filter: 0, default_message_notifications: 0 });
    let creates = 0;
    client.rest.get = async route => {
      if (route === '/guilds/' + GUILD_ID + '/roles') return [...definitions.values()].map(role => ({ ...role }));
      if (route === '/guilds/' + GUILD_ID + '/members/' + BOT_ID) return {
        user: { id: BOT_ID, bot: true, username: 'Pet Crackers', discriminator: '0', avatar: null },
        roles: [botRoleId], joined_at: '2026-01-01T00:00:00Z', deaf: false, mute: false,
      };
      assert.fail('Unexpected read: ' + route);
    };
    client.rest.post = async (route, { body }) => {
      assert.equal(route, '/guilds/' + GUILD_ID + '/roles'); creates++;
      const role = { ...body, id: (++sequence).toString(), permissions: '0', managed: false, position: 1 };
      definitions.set(role.id, role); return role;
    };
    env.client = client; env.guild = guild;
    const rename = fs.rename; let changed = false;
    const stub = t.mock.method(fs, 'rename', async (source, destination) => {
      const result = await rename(source, destination);
      if (destination === statePath(env) && !changed && (await readState(env)).pendingCreate === '100') {
        changed = true;
        if (change === 'new-role') {
          const role = { id: '400000000000000001', name: 'Level 100', permissions: '0', managed: false, position: 1 };
          definitions.set(role.id, role); client.actions.GuildRoleCreate.handle({ guild_id: GUILD_ID, role });
        } else {
          const role = { ...definitions.get(botRoleId), permissions: '0' };
          definitions.set(role.id, role); client.actions.GuildRoleUpdate.handle({ guild_id: GUILD_ID, role });
        }
      }
      return result;
    });
    const result = await run(env); stub.mock.restore();
    assert.ok(changed, change); assert.equal(creates, 0, change);
    assert.equal(result.code, change === 'new-role' ? 'ROLE_STATE_UNCERTAIN' : 'MISSING_PERMISSIONS', change);
    assert.equal((await readState(env)).pendingCreate, null, change);
    if (change === 'permission') definitions.set(botRoleId, { ...definitions.get(botRoleId), permissions: String(P.ManageRoles) });
    assert.equal((await run(env)).status, 'complete', change);
    assert.equal(creates, change === 'new-role' ? 6 : 7, change);
  }
});

test('a failed unsent-marker retirement preserves uncertainty and still sends no role create', async t => {
  const env = await environment(t); const rename = fs.rename; let appeared;
  const stub = t.mock.method(fs, 'rename', async (source, destination) => {
    if (destination === statePath(env) && appeared && JSON.parse(await fs.readFile(source, 'utf8')).pendingCreate === null) {
      throw Object.assign(new Error('State replacement unavailable.'), { code: 'EIO' });
    }
    const result = await rename(source, destination);
    if (destination === statePath(env) && !appeared && (await readState(env)).pendingCreate === '100') {
      appeared = env.guild.addExisting({ name: 'Level 100' });
    }
    return result;
  });
  const result = await run(env); stub.mock.restore();
  assert.equal(result.code, 'STATE_WRITE_FAILED');
  assert.equal(env.guild.mutations.length, 0);
  assert.equal((await readState(env)).pendingCreate, '100');
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await readState(env)).roleIds['100'], appeared.id);
  assert.equal(env.guild.mutations.length, 6);
});

test('a missing or renamed saved role is never replaced during an unfinished setup', async t => {
  for (const kind of ['missing', 'renamed']) {
    const env = await environment(t);
    const savedRole = env.guild.addExisting({ name: kind === 'renamed' ? 'Renamed by owner' : 'Level 100' });
    const saved = JSON.stringify({ schema: 1, version: LEVEL_ROLES_VERSION, guildId: GUILD_ID, roleIds: { '100': savedRole.id }, completedVersion: null });
    await fs.writeFile(statePath(env), saved);
    if (kind === 'missing') env.guild.authoritative.delete(savedRole.id);
    assert.equal((await run(env)).status, 'pending');
    assert.equal(env.guild.mutations.length, 0);
    assert.equal(await fs.readFile(statePath(env), 'utf8'), saved);
  }
});

test('malformed, incomplete-completed, or unreadable saved state is preserved without role changes', async t => {
  for (const source of ['{broken', 'null', '[]', JSON.stringify({ schema: 1, version: LEVEL_ROLES_VERSION, guildId: GUILD_ID, roleIds: {}, completedVersion: LEVEL_ROLES_VERSION })]) {
    const env = await environment(t);
    await fs.writeFile(statePath(env), source);
    assert.equal((await run(env)).code, 'STATE_INVALID');
    assert.equal(await fs.readFile(statePath(env), 'utf8'), source);
    assert.equal(env.guild.mutations.length, 0);
  }
  const env = await environment(t);
  await fs.mkdir(statePath(env));
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.ok((await fs.stat(statePath(env))).isDirectory());
  assert.equal(env.guild.mutations.length, 0);
});

test('conflicting guild bindings and duplicate saved IDs cannot reset or redirect role setup', async t => {
  for (const kind of ['guild', 'duplicate-id']) {
    const env = await environment(t);
    const saved = JSON.stringify({
      schema: 1, version: LEVEL_ROLES_VERSION, guildId: kind === 'guild' ? OTHER_GUILD_ID : GUILD_ID,
      roleIds: kind === 'duplicate-id' ? { '1': '400000000000000099', '5': '400000000000000099' } : {}, completedVersion: null,
    });
    await fs.writeFile(statePath(env), saved);
    const result = await run(env);
    assert.equal(result.code, kind === 'guild' ? 'GUILD_BINDING_CONFLICT' : 'STATE_INVALID');
    assert.equal(await fs.readFile(statePath(env), 'utf8'), saved);
    assert.equal(env.guild.mutations.length, 0);
  }
  const env = await environment(t);
  await fs.writeFile(path.join(env.dataDir, 'server-layout.json'), 'null');
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.equal(await fs.readFile(path.join(env.dataDir, 'server-layout.json'), 'utf8'), 'null');
  assert.equal(env.guild.mutations.length, 0);
});

test('failed or incomplete fresh role lists never authorize creation from stale cache', async t => {
  for (const kind of ['forbidden', 'timeout', 'null', 'bad-entry', 'empty', 'missing-everyone']) {
    const env = await environment(t);
    if (kind === 'forbidden') env.guild.fetchError = Object.assign(new Error('Forbidden.'), { status: 403, code: 50013 });
    if (kind === 'timeout') env.guild.fetchError = Object.assign(new Error('Timeout.'), { code: 'ETIMEDOUT' });
    if (kind === 'null') env.guild.malformedFetch = null;
    if (kind === 'bad-entry') env.guild.malformedFetch = new Collection([['invalid', null]]);
    if (kind === 'empty') env.guild.malformedFetch = new Collection();
    if (kind === 'missing-everyone') {
      const role = env.guild.addExisting({ name: 'Level 100' });
      env.guild.malformedFetch = new Collection([[role.id, role]]);
    }
    assert.equal((await run(env)).status, 'pending');
    assert.equal(env.guild.mutations.length, 0);
  }
});

test('completed setup preserves later manual role renames, deletions, colors, and permissions', async t => {
  const env = await environment(t);
  assert.equal((await run(env)).status, 'complete');
  const saved = await readState(env);
  const renamed = env.guild.authoritative.get(saved.roleIds['1']);
  renamed.name = 'My renamed milestone';
  renamed.color = 0x123456;
  renamed.permissions = new PermissionsBitField([P.ManageMessages]);
  env.guild.authoritative.delete(saved.roleIds['5']);
  const fetchCount = env.guild.fetchCount;
  env.guild.fetchError = new Error('No subsequent role fetch should be needed.');
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.mutations.length, 7);
  assert.equal(env.guild.fetchCount, fetchCount);
  assert.equal(renamed.name, 'My renamed milestone');
  assert.equal(renamed.color, 0x123456);
  assert.equal(renamed.permissions.bitfield, P.ManageMessages);
  assert.equal(env.guild.authoritative.has(saved.roleIds['5']), false);
  assert.deepEqual(env.guild.forbiddenCalls, []);
});

test('an unknown role-create result is never repeated while its role is absent', async t => {
  const env = await environment(t);
  env.guild.failNextCreate = Object.assign(new Error('Unknown request outcome'), { code: 'ECONNRESET' });
  assert.equal((await run(env)).status, 'pending');
  const first = await readState(env);
  assert.equal(first.pendingCreate, '100');
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await run(env)).code, 'ROLE_CREATE_UNCERTAIN');
    assert.equal(env.guild.mutations.length, 1);
    assert.equal((await readState(env)).pendingCreate, '100');
  }
  // A delayed authoritative appearance resolves the intent; only the six
  // genuinely different remaining roles may then be created.
  const appeared = env.guild.addExisting(env.guild.mutations[0].options);
  assert.equal((await run(env)).status, 'complete');
  const completed = await readState(env);
  assert.equal(completed.roleIds['100'], appeared.id);
  assert.equal(completed.pendingCreate, null);
  assert.equal(env.guild.mutations.filter(item => item.options.name === 'Level 100').length, 1);
  assert.equal(requestedRoles(env.guild).length, 7);
});

test('a definitively rejected role create remains retryable without retaining uncertain intent', async t => {
  for (const status of [400, 403, 429]) {
    const env = await environment(t);
    env.guild.failNextCreate = Object.assign(new Error('Rejected request'), { status });
    assert.equal((await run(env)).status, 'pending');
    assert.equal((await readState(env)).pendingCreate, null, String(status));
    assert.equal((await run(env)).status, 'complete', String(status));
    assert.equal(requestedRoles(env.guild).length, 7);
  }
});

test('a server-side role-create failure retains uncertain intent instead of retrying its POST', async t => {
  const env = await environment(t);
  env.guild.failNextCreate = Object.assign(new Error('Server-side failure'), { status: 503 });
  assert.equal((await run(env)).status, 'pending');
  assert.equal((await readState(env)).pendingCreate, '100');
  assert.equal((await run(env)).code, 'ROLE_CREATE_UNCERTAIN');
  assert.equal(env.guild.mutations.length, 1);
  assert.equal(requestedRoles(env.guild).length, 0);
});

test('legacy partial role state without the additive create marker preserves its saved IDs', async t => {
  const env = await environment(t);
  const role = env.guild.addExisting({ name: 'Level 100' });
  await fs.writeFile(statePath(env), JSON.stringify({ schema: 1, version: LEVEL_ROLES_VERSION, guildId: GUILD_ID,
    roleIds: { 100: role.id }, completedVersion: null }));
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await readState(env)).roleIds['100'], role.id);
  assert.equal(env.guild.mutations.length, 6);
  assert.equal(env.guild.mutations.some(item => item.options.name === 'Level 100'), false);
});

test('damaged pending role-create bindings are preserved without Discord mutations', async t => {
  for (const scenario of ['unknown-level', 'already-bound', 'completed-pending']) {
    const env = await environment(t);
    const state = { schema: 1, version: LEVEL_ROLES_VERSION, guildId: GUILD_ID,
      roleIds: {}, completedVersion: null, pendingCreate: '100' };
    if (scenario === 'unknown-level') state.pendingCreate = '2';
    if (scenario === 'already-bound') state.roleIds['100'] = env.guild.addExisting({ name: 'Level 100' }).id;
    if (scenario === 'completed-pending') {
      for (const spec of LEVEL_ROLES) state.roleIds[String(spec.level)] = env.guild.addExisting({ name: spec.name }).id;
      state.completedVersion = LEVEL_ROLES_VERSION;
    }
    const bytes = JSON.stringify(state);
    await fs.writeFile(statePath(env), bytes);
    assert.equal((await run(env)).code, 'STATE_INVALID', scenario);
    assert.equal(env.guild.mutations.length, 0, scenario);
    assert.equal(await fs.readFile(statePath(env), 'utf8'), bytes, scenario);
  }
});

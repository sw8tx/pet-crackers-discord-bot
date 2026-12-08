'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Client, Collection, PermissionsBitField, PermissionFlagsBits: P } = require('../bot/node_modules/discord.js');
const { assertCurrentAdministrator } = require('../bot/admin-authority.cjs');
const GUILD = '100000000000000001';
const USER = '200000000000000001';
const OWNER = '200000000000000002';
const ROLE = '300000000000000001';

function fixture() {
  const calls = [];
  const guild = { id: GUILD, ownerId: OWNER };
  const role = { id: GUILD, guild, permissions: new PermissionsBitField(0n) };
  const member = { id: USER, guild, user: { id: USER, bot: false }, permissions: new PermissionsBitField(P.Administrator) };
  guild.fetch = async () => { calls.push('guild'); return guild; };
  guild.roles = { fetch: async () => { calls.push('roles'); return new Collection([[GUILD, role]]); } };
  guild.members = { fetch: async options => { calls.push('member'); assert.deepEqual(options, { user: USER, force: true, cache: false }); return member; } };
  return { guild, member, role, calls };
}

test('fresh ownership, roles and one member authorize only a fixed safe projection', async () => {
  const env = fixture();
  const authority = await assertCurrentAdministrator(env.guild, USER);
  assert.deepEqual(authority, { userId: USER, guildId: GUILD, owner: false });
  assert.equal(Object.isFrozen(authority), true);
  assert.equal(Object.getOwnPropertyDescriptor(authority, 'assertCurrent').enumerable, false);
  assert.doesNotThrow(() => authority.assertCurrent());
  assert.equal(JSON.stringify(authority), JSON.stringify({ userId: USER, guildId: GUILD, owner: false }));
  assert.deepEqual(env.calls, ['guild', 'roles', 'member']);
  env.guild.ownerId = USER; env.member.permissions = new PermissionsBitField(0n);
  assert.deepEqual(await assertCurrentAdministrator(env.guild, USER), { userId: USER, guildId: GUILD, owner: true });
});

test('revoked permissions, transferred ownership and departed or bot reviewers fail definitively', async () => {
  for (const kind of ['revoked', 'owner', 'left', 'bot']) {
    const env = fixture();
    if (kind === 'revoked') env.member.permissions = new PermissionsBitField(0n);
    if (kind === 'owner') {
      env.guild.ownerId = USER; env.member.permissions = new PermissionsBitField(0n);
      env.guild.fetch = async () => ({ id: GUILD, ownerId: OWNER });
    }
    if (kind === 'left') env.guild.members.fetch = async () => { throw Object.assign(new Error('Private API body'), { code: 10007, status: 404 }); };
    if (kind === 'bot') env.member.user.bot = true;
    await assert.rejects(assertCurrentAdministrator(env.guild, USER), { code: 'ADMIN_REQUIRED', message: 'ADMIN_REQUIRED' });
  }
});

test('incomplete and failed reads cannot authorize or expose raw errors', async () => {
  for (const kind of ['guild', 'roles', 'member', 'foreign-role', 'foreign-member', 'incomplete-member']) {
    const env = fixture();
    const fail = async () => { throw new Error('PRIVATE_TOKEN_AND_MEMBER_DATA'); };
    if (kind === 'guild') env.guild.fetch = fail;
    if (kind === 'roles') env.guild.roles.fetch = fail;
    if (kind === 'member') env.guild.members.fetch = fail;
    if (kind === 'foreign-role') env.role.guild = { id: '100000000000000002' };
    if (kind === 'foreign-member') env.member.guild = { id: '100000000000000002' };
    if (kind === 'incomplete-member') delete env.member.user.bot;
    await assert.rejects(assertCurrentAdministrator(env.guild, USER), { code: 'ADMIN_STATE_UNCERTAIN', message: 'ADMIN_STATE_UNCERTAIN' });
  }
});

test('invalid inputs are rejected before any authority request', async () => {
  const env = fixture();
  await assert.rejects(assertCurrentAdministrator(env.guild, '../../unrelated'), { code: 'ADMIN_STATE_UNCERTAIN' });
  assert.deepEqual(env.calls, []);
});

test('actual SDK role-cache refresh removes an old Administrator grant before authorization', async () => {
  const client = new Client({ intents: [] });
  let allowed = true;
  const roles = () => [{ id: GUILD, name: '@everyone', permissions: '0', position: 0, managed: false },
    { id: ROLE, name: 'Team', permissions: allowed ? String(P.Administrator) : '0', position: 1, managed: false }];
  const data = () => ({ id: GUILD, name: 'Pet Crackers', owner_id: OWNER, roles: roles(), channels: [], emojis: [],
    features: [], members: [], verification_level: 0, explicit_content_filter: 0, default_message_notifications: 0 });
  const guild = client.guilds._add(data());
  const requested = [];
  client.rest.get = async route => {
    requested.push(route);
    if (route === '/guilds/' + GUILD) return data();
    if (route === '/guilds/' + GUILD + '/roles') return roles();
    if (route === '/guilds/' + GUILD + '/members/' + USER) return {
      user: { id: USER, username: 'Reviewer', discriminator: '0', avatar: null, bot: false },
      roles: [ROLE], joined_at: '2026-01-01T00:00:00Z', deaf: false, mute: false,
    };
    assert.fail('Unexpected authority request: ' + route);
  };
  assert.equal((await assertCurrentAdministrator(guild, USER)).owner, false);
  allowed = false;
  await assert.rejects(assertCurrentAdministrator(guild, USER), { code: 'ADMIN_REQUIRED' });
  assert.equal(requested.length, 6);
  assert.equal(guild.roles.cache.get(ROLE).permissions.has(P.Administrator), false);
});

function sdkFixture({ owner = false } = {}) {
  const client = new Client({ intents: [] });
  client.user = client.users._add({ id: '200000000000000099', bot: true, username: 'Pet Crackers', discriminator: '0' });
  const roleData = () => [{ id: GUILD, name: '@everyone', permissions: '0', position: 0, managed: false },
    { id: ROLE, name: 'Team', permissions: owner ? '0' : String(P.Administrator), position: 1, managed: false }];
  const data = () => ({ id: GUILD, name: 'Pet Crackers', owner_id: owner ? USER : OWNER, roles: roleData(), channels: [], emojis: [],
    features: [], members: [], verification_level: 0, explicit_content_filter: 0, default_message_notifications: 0 });
  const memberData = () => ({ user: { id: USER, username: 'Reviewer', discriminator: '0', avatar: null, bot: false },
    roles: [ROLE], joined_at: '2026-01-01T00:00:00Z', deaf: false, mute: false });
  const guild = client.guilds._add(data());
  const cachedMember = guild.members._add(memberData());
  const env = { client, guild, cachedMember, memberData, roleData, calls: [] };
  const fetchMember = guild.members.fetch.bind(guild.members);
  guild.members.fetch = async options => { env.fetchedMember = await fetchMember(options); return env.fetchedMember; };
  client.rest.get = async route => {
    env.calls.push(route);
    if (route === '/guilds/' + GUILD) {
      const current = data();
      // REST Get Guild has no members/channels list; those are gateway fields.
      delete current.members; delete current.channels;
      return current;
    }
    if (route === '/guilds/' + GUILD + '/roles') return roleData();
    if (route === '/guilds/' + GUILD + '/members/' + USER) { await env.duringMember?.(); return memberData(); }
    assert.fail('Unexpected authority request: ' + route);
  };
  return env;
}

test('real SDK authority snapshots reject later role, owner, member and bot-eligibility changes without another read', async t => {
  for (const kind of ['role', 'owner', 'membership', 'member-left', 'bot']) await t.test(kind, async () => {
    const env = sdkFixture({ owner: kind === 'owner' });
    const authority = await assertCurrentAdministrator(env.guild, USER);
    assert.notEqual(env.fetchedMember, env.cachedMember, 'cache:false returns a separate fresh SDK member.');
    assert.doesNotThrow(() => authority.assertCurrent());
    if (kind === 'role') env.client.actions.GuildRoleUpdate.handle({ guild_id: GUILD,
      role: { ...env.roleData()[1], permissions: '0' } });
    if (kind === 'owner') env.client.actions.GuildUpdate.handle({ id: GUILD, owner_id: OWNER });
    if (kind === 'membership') env.client.actions.GuildMemberUpdate.handle({ ...env.memberData(), guild_id: GUILD, roles: [] }, { status: 0 });
    if (kind === 'member-left') env.client.actions.GuildMemberRemove.handle({ guild_id: GUILD, user: { id: USER } }, { status: 0 });
    if (kind === 'bot') env.client.actions.GuildMemberUpdate.handle({ ...env.memberData(), guild_id: GUILD,
      user: { ...env.memberData().user, bot: true } }, { status: 0 });
    assert.throws(() => authority.assertCurrent(), error => ['ADMIN_REQUIRED', 'ADMIN_STATE_UNCERTAIN'].includes(error.code));
    assert.equal(env.calls.length, 3, 'A prepared authority check must not start another REST round.');
    assert.deepEqual(Object.keys(authority).sort(), ['guildId', 'owner', 'userId']);
  });
});

test('observed SDK changes during the final member fetch invalidate earlier owner or role evidence', async t => {
  for (const kind of ['owner', 'role']) await t.test(kind, async () => {
    const env = sdkFixture({ owner: kind === 'owner' });
    env.duringMember = () => {
      if (kind === 'owner') env.client.actions.GuildUpdate.handle({ id: GUILD, owner_id: OWNER });
      else env.client.actions.GuildRoleUpdate.handle({ guild_id: GUILD, role: { ...env.roleData()[1], permissions: '0' } });
    };
    await assert.rejects(assertCurrentAdministrator(env.guild, USER), error => ['ADMIN_REQUIRED', 'ADMIN_STATE_UNCERTAIN'].includes(error.code));
    assert.equal(env.calls.length, 3);
  });
});

test('another unchanged SDK authority refresh does not invalidate a prepared administrator', async () => {
  const env = sdkFixture();
  const first = await assertCurrentAdministrator(env.guild, USER);
  const second = await assertCurrentAdministrator(env.guild, USER);
  // Get Guild refreshes the SDK role objects even when their authority fields
  // did not change. Concurrent private workflows must not reject one another.
  assert.doesNotThrow(() => first.assertCurrent());
  assert.doesNotThrow(() => second.assertCurrent());
  assert.equal(env.calls.length, 6);
});

test('a stale SDK Administrator role absent from the complete fresh definitions cannot authorize a reviewer', async () => {
  const env = sdkFixture(); const get = env.client.rest.get;
  env.client.rest.get = async route => {
    const response = await get(route);
    return route === '/guilds/' + GUILD + '/roles' ? response.filter(role => role.id !== ROLE) : response;
  };
  await assert.rejects(assertCurrentAdministrator(env.guild, USER), { code: 'ADMIN_STATE_UNCERTAIN' });
  assert.equal(env.guild.roles.cache.get(ROLE).permissions.has(P.Administrator), true,
    'The guard neither authorizes from nor rewrites the contradictory SDK cache.');
  assert.equal(env.calls.length, 2, 'Contradictory complete-role evidence stops before another request.');
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Client, ChannelType, PermissionsBitField, PermissionFlagsBits: P } = require('../bot/node_modules/discord.js');
const { assertRoleMutationSafety } = require('../bot/role-safety.cjs');

const GUILD = '100000000000000001';
const CHANNEL = '200000000000000001';
const BOT = '300000000000000001';
const BOT_ROLE = '310000000000000001';
const TARGET = '400000000000000001';
const OTHER = '400000000000000002';

function environment() {
  const client = new Client({ intents: [] });
  client.user = client.users._add({ id: BOT, bot: true, username: 'Pet Crackers', discriminator: '0', avatar: null });
  const definitions = new Map([
    [GUILD, { id: GUILD, name: '@everyone', permissions: String(P.ViewChannel), position: 0, managed: false }],
    [BOT_ROLE, { id: BOT_ROLE, name: 'Bot', permissions: String(P.ManageRoles), position: 10, managed: true }],
    [TARGET, { id: TARGET, name: 'Game Updates', permissions: '0', position: 1, managed: false }],
  ]);
  const guild = client.guilds._add({ id: GUILD, name: 'Pet Crackers', owner_id: '300000000000000099',
    roles: [...definitions.values()], channels: [], emojis: [], features: [], members: [], unavailable: false,
    verification_level: 0, explicit_content_filter: 0, default_message_notifications: 0 });
  const env = { client, guild, definitions, requested: [] };
  env.changeRole = (id, changes) => {
    const data = { ...definitions.get(id), id, ...changes };
    definitions.set(id, data);
    guild.roles._add(data);
  };
  client.rest.get = async route => {
    env.requested.push(route);
    if (route === '/guilds/' + GUILD + '/roles') return [...definitions.values()].map(role => ({ ...role }));
    if (route === '/guilds/' + GUILD + '/members/' + BOT) return {
      user: { id: BOT, bot: true, username: 'Pet Crackers', discriminator: '0', avatar: null },
      roles: [BOT_ROLE], joined_at: '2026-01-01T00:00:00Z', deaf: false, mute: false,
    };
    if (route === '/guilds/' + GUILD + '/channels') {
      await env.duringChannels?.();
      return [{ id: CHANNEL, guild_id: GUILD, type: ChannelType.GuildText, name: 'welcome',
        parent_id: null, permission_overwrites: [], position: 0 }];
    }
    assert.fail('Unexpected read: ' + route);
  };
  return env;
}
const check = env => assertRoleMutationSafety(env.guild, {
  botId: BOT, roles: [{ id: TARGET, name: 'Game Updates' }], sourceIds: [CHANNEL],
});

test('real SDK decorative-role checks accept fresh zero-permission roles below the bot', async () => {
  const env = environment();
  const checked = await check(env);
  assert.equal(checked.channels.get(CHANNEL), env.guild.channels.cache.get(CHANNEL));
  assert.equal(checked.me.id, BOT);
  assert.equal(env.requested.length, 3);
});

test('role mutations reject privileges, hierarchy and authority changes during the channel read', async t => {
  for (const [scenario, code] of [
    ['target-permissions', 'ROLE_NAME_CONFLICT'], ['target-managed', 'ROLE_NAME_CONFLICT'],
    ['target-position', 'ROLE_HIERARCHY'], ['bot-permissions', 'MISSING_PERMISSIONS'],
    ['duplicate-name', 'ROLE_NAME_CONFLICT'],
  ]) await t.test(scenario, async () => {
    const env = environment();
    env.duringChannels = () => {
      if (scenario === 'target-permissions') env.changeRole(TARGET, { permissions: String(P.Administrator) });
      if (scenario === 'target-managed') env.changeRole(TARGET, { managed: true });
      if (scenario === 'target-position') env.changeRole(TARGET, { position: 20 });
      if (scenario === 'bot-permissions') env.changeRole(BOT_ROLE, { permissions: '0' });
      if (scenario === 'duplicate-name') env.changeRole(OTHER, { name: 'Game Updates', permissions: '0', position: 2, managed: false });
    };
    await assert.rejects(check(env), { code });
  });
});

test('real SDK channel creation invalidates a prepared role check before later dispatch', async () => {
  const env = environment(); const checked = await check(env);
  const id = '200000000000000002';
  env.client.actions.ChannelCreate.handle({ id, guild_id: GUILD, type: ChannelType.GuildText,
    name: 'new-private-area', parent_id: null, position: 1,
    permission_overwrites: [{ id: TARGET, type: 0, allow: String(P.ViewChannel), deny: '0' }] });
  assert.equal(checked.channels.has(id), false, 'The completed REST collection predates this gateway event.');
  assert.equal(env.guild.channels.cache.has(id), true);
  assert.throws(() => checked.assertCurrent(), { code: 'ROLE_STATE_UNCERTAIN' });
  assert.equal(env.requested.length, 3, 'Invalidation must not add another network round trip.');
});

test('real SDK channels added during the final REST read cannot hide target-role access or restrictions', async () => {
  for (const kind of ['allow', 'deny']) {
    const env = environment(); const id = '200000000000000003';
    env.duringChannels = () => env.client.actions.ChannelCreate.handle({
      id, guild_id: GUILD, type: ChannelType.GuildText, name: 'new-private-area', parent_id: null, position: 1,
      permission_overwrites: [{ id: TARGET, type: 0, allow: '0', deny: '0', [kind]: String(P.ViewChannel) }],
    });
    await assert.rejects(check(env), { code: 'ROLE_ACCESS_CONFLICT' }, kind);
    assert.equal(env.guild.channels.cache.has(id), true, kind);
    assert.equal(env.requested.length, 3, 'Known unsafe cache evidence invalidates REST without another request.');
  }
});

test('real SDK channel replacement and later overwrites invalidate the older collected channel object', async () => {
  const env = environment(); const checked = await check(env);
  const data = { id: CHANNEL, guild_id: GUILD, type: ChannelType.GuildAnnouncement,
    name: 'welcome', parent_id: null, position: 0, permission_overwrites: [] };
  env.client.actions.ChannelUpdate.handle(data);
  assert.notEqual(env.guild.channels.cache.get(CHANNEL), checked.channels.get(CHANNEL),
    'A real text-to-announcement update replaces the SDK channel object.');
  env.client.actions.ChannelUpdate.handle({ ...data,
    permission_overwrites: [{ id: TARGET, type: 0, allow: String(P.ViewChannel), deny: '0' }] });
  assert.equal(checked.channels.get(CHANNEL).permissionOverwrites.cache.has(TARGET), false);
  assert.throws(() => checked.assertCurrent(), { code: 'ROLE_STATE_UNCERTAIN' });
  assert.equal(env.requested.length, 3);
});

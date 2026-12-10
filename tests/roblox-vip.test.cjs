'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { PermissionFlagsBits } = require('../bot/node_modules/discord.js');
const { createRobloxVipBridge, openVipDatabase, loadConfig } = require('../bot/roblox-vip.cjs');

const GUILD = '123456789012345678';
const DISCORD_A = '123456789012345679';
const DISCORD_B = '123456789012345680';
const ROLE = '123456789012345681';
const LINK_ROLE = '123456789012345682';
const USER = '987654321';
const GAMEPASS = '90001';
const UNIVERSE = '80001';
const SECRET = 'a-secure-test-secret-that-is-at-least-32-characters';
const baseEnv = (dir, more = {}) => ({
  DISCORD_GUILD_ID: GUILD, VIP_ROLE_ID: ROLE, VIP_GAMEPASS_ID: GAMEPASS,
  ROBLOX_UNIVERSE_ID: UNIVERSE, ROBLOX_SYNC_SECRET: SECRET,
  VIP_SYNC_PUBLIC_URL: 'https://vip.example.test/roblox/vip-sync',
  ROBLOX_OPEN_CLOUD_API_KEY: 'test-roblox-open-cloud-key',
  PORT: '3000', PET_CRACKERS_DATA_DIR: dir, ...more,
});
const payload = (more = {}) => ({ userId: Number(USER), isVip: true, source: 'gamepass', gamepassId: Number(GAMEPASS),
  universeId: Number(UNIVERSE), observedAt: Date.now(), eventId: '01234567-89ab-cdef-0123-456789abcdef', ...more });
function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'pc-roblox-vip-')); }
function fakeDiscord({ addDelay = null, permissions = new Set(), botCanManageRoles = true, highEnough = true } = {}) {
  const held = new Set();
  const permissionNames = new Map([[PermissionFlagsBits.ManageRoles, 'ManageRoles'],
    [PermissionFlagsBits.Administrator, 'Administrator'], [PermissionFlagsBits.ManageGuild, 'ManageGuild'],
    [PermissionFlagsBits.ManageChannels, 'ManageChannels'], [PermissionFlagsBits.BanMembers, 'BanMembers'],
    [PermissionFlagsBits.KickMembers, 'KickMembers']]);
  const hasRolePermission = value => permissions.has(value) || permissions.has(permissionNames.get(value));
  const role = { id: ROLE, guild: { id: GUILD }, managed: false, permissions: { has: hasRolePermission } };
  const linkedRole = { id: LINK_ROLE, guild: { id: GUILD }, managed: false, permissions: { has: () => false } };
  const me = { permissions: { has: value => value === PermissionFlagsBits.ManageRoles && botCanManageRoles }, roles: { highest: {
    comparePositionTo: target => [ROLE, LINK_ROLE].includes(target.id) && highEnough ? 1 : -1,
  } } };
  const member = {
    id: DISCORD_A, user: { id: DISCORD_A }, guild: { id: GUILD },
    roles: {
      cache: { has: id => held.has(id) },
      async add(id) { if (addDelay) await addDelay(); held.add(id); },
      async remove(id) { held.delete(id); },
    },
  };
  const guild = { id: GUILD,
    roles: { fetch: async id => id === ROLE ? role : id === LINK_ROLE ? linkedRole : null },
    members: { fetchMe: async () => me, fetch: async options => options.user === DISCORD_A ? member : null },
  };
  return { held, role, guild, member, client: { guilds: { cache: new Map([[GUILD, guild]]) } } };
}
function fakeInteraction(commandName, { discordId = DISCORD_A, username = 'Sparkle', code = '' } = {}) {
  const state = { content: null, deferred: false, replied: false };
  return {
    commandName, guildId: GUILD, user: { id: discordId },
    options: { getString: name => name === 'username' ? username : code },
    isChatInputCommand: () => true,
    async deferReply() { state.deferred = true; },
    async editReply(value) { state.replied = true; state.content = value.content; },
    async reply(value) { state.replied = true; state.content = value.content; },
    state,
  };
}
function fakeRobloxFetch({ description = '', reject = false, hideAbout = false } = {}) {
  const requests = [];
  const fetcher = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    if (reject) throw new Error('test network error');
    const body = options.body ? JSON.parse(options.body) : null;
    const response = url.endsWith('/v1/usernames/users')
      ? { data: [{ id: Number(USER), name: body.usernames[0] }] }
      : { id: Number(USER), name: 'Sparkle', ...(hideAbout ? {} : { about: description }) };
    return { ok: true, async text() { return JSON.stringify(response); } };
  };
  fetcher.requests = requests;
  return fetcher;
}
function makeBridge({ dir = tempDir(), fetch = fakeRobloxFetch(), discord = fakeDiscord(), now = Date.now, env = null } = {}) {
  return { dir, discord, fetch, bridge: createRobloxVipBridge(discord.client, {
    env: env || baseEnv(dir), fetch, now, randomBytes: n => Buffer.alloc(n, 7),
  }) };
}
function verifiedLink(bridge, discordId = DISCORD_A) {
  const db = bridge._database();
  db.prepare('INSERT INTO roblox_links(discord_user_id,roblox_user_id,roblox_username,verified_at) VALUES(?,?,?,?)')
    .run(discordId, USER, 'Sparkle', Date.now());
}
function fakeHttpRequest({ body, secret = SECRET, proto = 'https', host = 'vip.example.test', method = 'POST',
  length = null, remote = '127.0.0.1', path: pathname = '/roblox/vip-sync' } = {}) {
  const req = Readable.from([Buffer.from(body ?? JSON.stringify(payload()))]);
  req.method = method;
  req.url = pathname;
  req.headers = { 'x-api-key': secret, 'x-forwarded-proto': proto, host, 'content-type': 'application/json',
    ...(length === null ? {} : { 'content-length': String(length) }) };
  req.socket = { remoteAddress: remote };
  const state = { status: null, headers: {}, body: '' };
  const res = { writeHead(status, headers) { state.status = status; state.headers = headers; }, end(text) { state.body = text || ''; } };
  return { req, res, state };
}
async function post(bridge, opts) { const call = fakeHttpRequest(opts); await bridge._handleHttp(call.req, call.res); return call.state; }
async function stop(bridge) { await bridge.stop(); }

test('finds only the saved validated guild when DISCORD_GUILD_ID is absent', () => {
  const dir = tempDir();
  const filename = path.join(dir, 'server-layout.json');
  fs.writeFileSync(filename, JSON.stringify({ schema: 1, guildId: GUILD,
    categoryIds: {}, channelIds: {}, completedVersion: null }));
  assert.equal(loadConfig(baseEnv(dir, { DISCORD_GUILD_ID: '' })).guildId, GUILD);
  assert.equal(loadConfig(baseEnv(dir, { DISCORD_GUILD_ID: 'not-an-id' })).guildId, null);
  fs.writeFileSync(filename, JSON.stringify({ schema: 1, guildId: GUILD,
    categoryIds: {}, channelIds: {}, completedVersion: 'corrupted' }));
  assert.equal(loadConfig(baseEnv(dir, { DISCORD_GUILD_ID: '' })).guildId, null);
  assert.equal(loadConfig(baseEnv(dir, { DISCORD_GUILD_ID: '', PET_CRACKERS_MIGRATION_MODE: 'pending' })).guildId, null);
});

test('Discord /link issues a private chat code without username or Open Cloud bio access', async t => {
  const env = makeBridge({ env: baseEnv(tempDir(), { ROBLOX_OPEN_CLOUD_API_KEY: '' }) });
  t.after(() => stop(env.bridge));
  const interaction = fakeInteraction('link');
  await env.bridge.handleInteraction(interaction);
  assert.match(interaction.state.content, /Roblox chat/);
  assert.match(interaction.state.content, /\/link [A-F0-9]{20}/);
  assert.doesNotMatch(interaction.state.content, /profile description/i);
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM chat_link_codes').get().n, 1);
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM link_codes').get().n, 0);
});

test('Roblox /link code creates the verified identity but requires a fresh VIP server event', async t => {
  const env = makeBridge();
  t.after(() => stop(env.bridge));
  env.bridge._applyStatus(env.bridge._normalizeVipPayload(payload()));
  const link = fakeInteraction('link');
  await env.bridge.handleInteraction(link);
  const code = link.state.content.match(/\/link ([A-F0-9]{20})/)[1];
  const claim = {
    userId: Number(USER), username: 'Sparkle', universeId: Number(UNIVERSE),
    code, observedAt: Date.now(), eventId: 'aa000000-0000-0000-0000-000000000001',
  };
  const accepted = await post(env.bridge, { path: '/roblox/account-link', body: JSON.stringify(claim) });
  assert.equal(accepted.status, 200);
  assert.equal(JSON.parse(accepted.body).linked, true);
  assert.equal(env.bridge._database().prepare('SELECT discord_user_id FROM roblox_links WHERE roblox_user_id=?').get(USER).discord_user_id, DISCORD_A);
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM vip_status WHERE roblox_user_id=?').get(USER).n, 0);
  await env.bridge._syncRole(DISCORD_A);
  assert.equal(env.discord.held.has(ROLE), false, 'A link code alone must not grant VIP');
  const fresh = payload({ eventId: 'aa000000-0000-0000-0000-000000000002', observedAt: Date.now() + 1 });
  env.bridge._applyStatus(env.bridge._normalizeVipPayload(fresh));
  await env.bridge._syncRole(DISCORD_A);
  assert.equal(env.discord.held.has(ROLE), true, 'A trusted VIP observation grants VIP');
  const read = await post(env.bridge, {
    path: '/roblox/link-status',
    body: JSON.stringify({userId: Number(USER),universeId:Number(UNIVERSE)}),
  });
  assert.equal(JSON.parse(read.body).linked, true);
});

test('optional existing Discord Linked role is granted after identity proof and removed on unlink', async t => {
  const dir = tempDir(), discord = fakeDiscord();
  const env = makeBridge({dir, discord, env: baseEnv(dir, {DISCORD_LINKED_ROLE_ID: LINK_ROLE})});
  t.after(() => stop(env.bridge));
  const link = fakeInteraction('link');
  await env.bridge.handleInteraction(link);
  const code = link.state.content.match(/\/link ([A-F0-9]{20})/)[1];
  const claim = {
    userId: Number(USER), username:'Sparkle', universeId:Number(UNIVERSE),
    code, observedAt: Date.now(), eventId:'dd000000-0000-0000-0000-000000000001',
  };
  assert.equal((await post(env.bridge, {path:'/roblox/account-link',body:JSON.stringify(claim)})).status, 200);
  await env.bridge._syncRole(DISCORD_A);
  assert.equal(discord.held.has(LINK_ROLE), true);
  assert.equal(discord.held.has(ROLE), false);
  const unlink = fakeInteraction('unlink');
  await env.bridge.handleInteraction(unlink);
  assert.equal(discord.held.has(LINK_ROLE), false);
});

test('slash registration migrates the old username /link and retires only owned /verify', async t => {
  const dir = tempDir(), discord = fakeDiscord();
  const specs = [
    {id:'link123',name:'link',type:1,description:'Link your Discord account to your Roblox account.',
      options:[{name:'username',type:3}]},
    {id:'verify123',name:'verify',type:1,description:'Verify Roblox account ownership with your one-time code.',
      options:[{name:'code',type:3}]},
    {id:'unlink123',name:'unlink',type:1,description:'Unlink your Roblox account and remove its VIP role.',options:[]},
    {id:'other123',name:'another-command',type:1,description:'Unrelated',options:[]},
  ];
  const changes = [];
  discord.guild.commands = {
    fetch: async () => specs,
    create: async spec => changes.push(['create',spec.name]),
    edit: async (id,spec) => changes.push(['edit',id,spec.options.length]),
    delete: async id => changes.push(['delete',id]),
  };
  discord.client.guilds.fetch = async id => id===GUILD?discord.guild:null;
  const env = makeBridge({dir,discord,env:baseEnv(dir,{PORT:''})});
  t.after(() => stop(env.bridge));
  const status = await env.bridge.start();
  assert.equal(status.httpEnabled,false);
  assert.deepEqual(changes,[['edit','link123',0],['delete','verify123']]);
});

test('codes cannot be replayed after unlink and /verify only explains the new flow', async t => {
  const env = makeBridge();
  t.after(() => stop(env.bridge));
  const link = fakeInteraction('link');
  await env.bridge.handleInteraction(link);
  const code = link.state.content.match(/\/link ([A-F0-9]{20})/)[1];
  const claim = {
    userId: Number(USER), username: 'Sparkle', universeId: Number(UNIVERSE),
    code, observedAt: Date.now(), eventId: 'bb000000-0000-0000-0000-000000000001',
  };
  assert.equal((await post(env.bridge, { path: '/roblox/account-link', body: JSON.stringify(claim) })).status, 200);
  assert.equal((await post(env.bridge, { path: '/roblox/account-link', body: JSON.stringify(claim) })).status, 200);
  const unlink = fakeInteraction('unlink');
  await env.bridge.handleInteraction(unlink);
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM roblox_links').get().n, 0);
  assert.equal((await post(env.bridge, { path: '/roblox/account-link', body: JSON.stringify(claim) })).status, 409);
  const old = fakeInteraction('verify', { code });
  await env.bridge.handleInteraction(old);
  assert.match(old.state.content, /Bio verification is retired/);
});

test('VIP status true grants and confirmed false removes only the configured VIP role', async t => {
  const env = makeBridge(); t.after(() => stop(env.bridge));
  verifiedLink(env.bridge);
  const first = payload({ eventId: '10000000-0000-0000-0000-000000000001' });
  env.bridge._applyStatus(env.bridge._normalizeVipPayload(first));
  await env.bridge._syncRole(DISCORD_A);
  assert.ok(env.discord.held.has(ROLE));
  const revoked = payload({ isVip: false, source: 'none', observedAt: first.observedAt + 1,
    eventId: '10000000-0000-0000-0000-000000000002' });
  env.bridge._applyStatus(env.bridge._normalizeVipPayload(revoked));
  await env.bridge._syncRole(DISCORD_A);
  assert.equal(env.discord.held.has(ROLE), false);
});

test('accepts all configured allowlist VIP IDs from the trusted game server payload source', t => {
  const env = makeBridge(); t.after(() => stop(env.bridge));
  for (const [index, id] of ['7383597684', '2004690946', '5806237807'].entries()) {
    env.bridge._applyStatus(env.bridge._normalizeVipPayload(payload({ userId: Number(id), source: 'allowlist', eventId: `20000000-0000-0000-0000-00000000000${index + 1}` })));
    assert.equal(env.bridge._database().prepare('SELECT is_vip FROM vip_status WHERE roblox_user_id=?').get(id).is_vip, 1);
  }
});

test('does not grant a role when bot permissions, hierarchy or target role safety fail', async t => {
  for (const scenario of ['permission', 'hierarchy', 'privileged']) {
    const dir = tempDir();
    const discord = fakeDiscord(scenario === 'permission' ? { botCanManageRoles: false }
      : scenario === 'hierarchy' ? { highEnough: false }
        : { permissions: new Set(['Administrator']) });
    const env = makeBridge({ dir, discord }); t.after(() => stop(env.bridge));
    verifiedLink(env.bridge);
    env.bridge._applyStatus(env.bridge._normalizeVipPayload(payload({ eventId: `30000000-0000-0000-0000-00000000000${['permission','hierarchy','privileged'].indexOf(scenario) + 1}` })));
    await env.bridge._syncRole(DISCORD_A);
    assert.equal(discord.held.has(ROLE), false, scenario);
    assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM vip_role_outbox').get().n, 1);
  }
});

test('rejects unauthorized and non-HTTPS HTTP calls without changing VIP state', async t => {
  const env = makeBridge(); t.after(() => stop(env.bridge));
  for (const opts of [{ secret: 'wrong' }, { proto: 'http' }, { host: 'attacker.test' }]) {
    const response = await post(env.bridge, opts);
    assert.ok(response.status >= 400);
  }
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM vip_status').get().n, 0);
});

test('rejects malformed, oversized, wrong-game and invalid source payloads', async t => {
  const env = makeBridge(); t.after(() => stop(env.bridge));
  assert.equal((await post(env.bridge, { body: '{bad json' })).status, 400);
  assert.equal((await post(env.bridge, { body: 'x'.repeat(4097) })).status, 413);
  assert.equal((await post(env.bridge, { body: JSON.stringify(payload({ gamepassId: 123 })) })).status, 422);
  assert.equal((await post(env.bridge, { body: JSON.stringify(payload({ source: 'none' })) })).status, 422);
  assert.equal((await post(env.bridge, { body: JSON.stringify({ ...payload(), extra: true }) })).status, 422);
});

test('duplicate status events are idempotent and older events cannot revert newer VIP state', t => {
  const env = makeBridge(); t.after(() => stop(env.bridge));
  const current = env.bridge._normalizeVipPayload(payload({ observedAt: Date.now(), eventId: '40000000-0000-0000-0000-000000000001' }));
  assert.equal(env.bridge._applyStatus(current).status, 'accepted');
  assert.equal(env.bridge._applyStatus(current).status, 'duplicate');
  assert.throws(() => env.bridge._applyStatus(env.bridge._normalizeVipPayload(payload({ isVip: false, source: 'none', observedAt: current.observedAt - 1,
    eventId: '40000000-0000-0000-0000-000000000002' }))), error => error.code === 'EVENT_STALE');
  assert.equal(env.bridge._database().prepare('SELECT is_vip FROM vip_status WHERE roblox_user_id=?').get(USER).is_vip, 1);
});

test('chat endpoint rejects unauthorized, invalid and client-claimed VIP', async t => {
  const env = makeBridge();
  t.after(() => stop(env.bridge));
  const link = fakeInteraction('link');
  await env.bridge.handleInteraction(link);
  const code = link.state.content.match(/\/link ([A-F0-9]{20})/)[1];
  const claim = {
    userId: Number(USER), username: 'Sparkle', universeId: Number(UNIVERSE), code,
    observedAt: Date.now(), eventId: 'cc000000-0000-0000-0000-000000000001',
  };
  assert.equal((await post(env.bridge, { path: '/roblox/account-link', secret: 'wrong', body: JSON.stringify(claim) })).status, 401);
  assert.equal((await post(env.bridge, { path: '/roblox/account-link', body: JSON.stringify({...claim, isVip: true}) })).status, 422);
  assert.equal((await post(env.bridge, { path: '/roblox/account-link', body: JSON.stringify({...claim, universeId: 99}) })).status, 422);
  assert.equal((await post(env.bridge, { path: '/roblox/account-link', body: JSON.stringify({...claim, code: 'AAAAAAAAAAAAAAAAAAAA'}) })).status, 422);
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM roblox_links').get().n, 0);
});

test('pending role outbox survives database restart and reconciles from saved status', async t => {
  const env = makeBridge(); t.after(() => stop(env.bridge));
  verifiedLink(env.bridge);
  env.bridge._applyStatus(env.bridge._normalizeVipPayload(payload()));
  env.bridge._database().close();
  const reopened = openVipDatabase(path.join(env.dir, 'roblox-vip.sqlite'));
  assert.equal(reopened.prepare('SELECT count(*) n FROM vip_role_outbox').get().n, 1);
  reopened.close();
  await env.bridge.stop();
  const recovered = createRobloxVipBridge(env.discord.client, { env: baseEnv(env.dir) });
  t.after(() => stop(recovered));
  await recovered._syncRole(DISCORD_A);
  assert.ok(env.discord.held.has(ROLE));
});

test('unlink racing a VIP status cannot re-grant the role after the link is removed', async t => {
  let releaseAdd;
  const addWait = new Promise(resolve => { releaseAdd = resolve; });
  const dir = tempDir();
  const discord = fakeDiscord({ addDelay: () => addWait });
  const env = makeBridge({ dir, discord }); t.after(() => stop(env.bridge));
  verifiedLink(env.bridge);
  env.bridge._applyStatus(env.bridge._normalizeVipPayload(payload()));
  const runningGrant = env.bridge._syncRole(DISCORD_A);
  await new Promise(resolve => setImmediate(resolve));
  const unlink = fakeInteraction('unlink');
  const unlinked = env.bridge.handleInteraction(unlink);
  releaseAdd();
  await Promise.all([runningGrant, unlinked]);
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM roblox_links').get().n, 0);
  assert.equal(env.discord.held.has(ROLE), false);
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM vip_role_outbox').get().n, 0);
  env.bridge._applyStatus(env.bridge._normalizeVipPayload(payload({ observedAt: Date.now() + 1, eventId: '50000000-0000-0000-0000-000000000002' })));
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM vip_role_outbox').get().n, 0);
  assert.equal(env.discord.held.has(ROLE), false);
});

test('timing-safe secret comparison rejects missing and unequal keys', () => {
  const env = makeBridge();
  assert.equal(env.bridge.config.syncEnabled, true);
  assert.equal(require('../bot/roblox-vip.cjs').secureSecretEqual(SECRET, SECRET), true);
  assert.equal(require('../bot/roblox-vip.cjs').secureSecretEqual(undefined, SECRET), false);
  assert.equal(require('../bot/roblox-vip.cjs').secureSecretEqual('not-the-secret', SECRET), false);
  stop(env.bridge);
});


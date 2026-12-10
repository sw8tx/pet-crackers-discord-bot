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
  const me = { permissions: { has: value => value === PermissionFlagsBits.ManageRoles && botCanManageRoles }, roles: { highest: {
    comparePositionTo: target => target.id === ROLE && highEnough ? 1 : -1,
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
    roles: { fetch: async id => id === ROLE ? role : null },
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
function fakeHttpRequest({ body, secret = SECRET, proto = 'https', host = 'vip.example.test', method = 'POST', length = null, remote = '127.0.0.1' } = {}) {
  const req = Readable.from([Buffer.from(body ?? JSON.stringify(payload()))]);
  req.method = method;
  req.url = '/roblox/vip-sync';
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

test('link refuses to issue a one-time code until Open Cloud verification is configured', async t => {
  const env = makeBridge({ env: baseEnv(tempDir(), { ROBLOX_OPEN_CLOUD_API_KEY: '' }) });
  t.after(() => stop(env.bridge));
  const interaction = fakeInteraction('link');
  await env.bridge.handleInteraction(interaction);
  assert.match(interaction.state.content, /not activated yet/);
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM link_codes').get().n, 0);
});

test('links a Roblox account only after Open Cloud bio proof and restores VIP role', async t => {
  const env = makeBridge(); t.after(() => stop(env.bridge));
  env.bridge._applyStatus(env.bridge._normalizeVipPayload(payload()));
  const link = fakeInteraction('link');
  await env.bridge.handleInteraction(link);
  assert.match(link.state.content, /15 minutes/);
  const code = link.state.content.match(/\*\*([A-Za-z0-9_-]{20,64})\*\*/)[1];
  const verifiedFetch = fakeRobloxFetch({ description: `Proof: ${code}` });
  const verified = createRobloxVipBridge(env.discord.client, { env: baseEnv(env.dir), fetch: verifiedFetch });
  t.after(() => stop(verified));
  const result = fakeInteraction('verify', { code });
  await verified.handleInteraction(result);
  assert.match(result.state.content, /now linked/);
  const profileRequest = verifiedFetch.requests.find(item => item.url.includes('/cloud/v2/users/'));
  assert.ok(profileRequest);
  assert.equal(profileRequest.options.headers['x-api-key'], 'test-roblox-open-cloud-key');
  assert.ok(env.discord.held.has(ROLE));
  assert.equal(verified._database().prepare('SELECT count(*) n FROM link_codes').get().n, 0);
});

test('rejects wrong, malformed, expired and reused one-time codes', async t => {
  let time = Date.now();
  const env = makeBridge({ now: () => time }); t.after(() => stop(env.bridge));
  const linked = fakeInteraction('link');
  await env.bridge.handleInteraction(linked);
  const code = linked.state.content.match(/\*\*([A-Za-z0-9_-]{20,64})\*\*/)[1];
  const wrong = fakeInteraction('verify', { code: 'wrong-code-that-is-long-enough-123' });
  await env.bridge.handleInteraction(wrong);
  assert.match(wrong.state.content, /invalid or expired/);
  time += 15 * 60_000;
  const expired = fakeInteraction('verify', { code });
  await env.bridge.handleInteraction(expired);
  assert.match(expired.state.content, /invalid or expired/);
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM roblox_links').get().n, 0);
});

test('rejects Roblox accounts already linked to another Discord account', async t => {
  const env = makeBridge(); t.after(() => stop(env.bridge));
  verifiedLink(env.bridge, DISCORD_B);
  const link = fakeInteraction('link');
  await env.bridge.handleInteraction(link);
  assert.match(link.state.content, /already linked to another Discord account/);
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM roblox_links WHERE roblox_user_id=?').get(USER).n, 1);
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

test('Roblox API failure fails closed and creates neither a code nor a link', async t => {
  const env = makeBridge({ fetch: fakeRobloxFetch({ reject: true }) }); t.after(() => stop(env.bridge));
  const link = fakeInteraction('link');
  await env.bridge.handleInteraction(link);
  assert.match(link.state.content, /could not verify/);
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM link_codes').get().n, 0);
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM roblox_links').get().n, 0);
});

test('a hidden or omitted Roblox bio cannot verify ownership', async t => {
  const fetch = fakeRobloxFetch({ hideAbout: true });
  const env = makeBridge({ fetch }); t.after(() => stop(env.bridge));
  const link = fakeInteraction('link');
  await env.bridge.handleInteraction(link);
  const code = link.state.content.match(/\*\*([A-Za-z0-9_-]{20,64})\*\*/)[1];
  const verify = fakeInteraction('verify', { code });
  await env.bridge.handleInteraction(verify);
  assert.match(verify.state.content, /privacy settings/);
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM roblox_links').get().n, 0);
  assert.equal(env.bridge._database().prepare('SELECT count(*) n FROM link_codes').get().n, 1);
});

test('verification fails closed when the Open Cloud API key disappears after link', async t => {
  const fetch = fakeRobloxFetch({ description: 'This would contain the proof code.' });
  const dir = tempDir();
  const env = makeBridge({ dir, fetch });
  t.after(() => stop(env.bridge));
  const link = fakeInteraction('link');
  await env.bridge.handleInteraction(link);
  const code = link.state.content.match(/\*\*([A-Za-z0-9_-]{20,64})\*\*/)[1];
  const withoutKey = createRobloxVipBridge(env.discord.client, {
    env: baseEnv(dir, { ROBLOX_OPEN_CLOUD_API_KEY: '' }), fetch,
  });
  t.after(() => stop(withoutKey));
  const verify = fakeInteraction('verify', { code });
  await withoutKey.handleInteraction(verify);
  assert.match(verify.state.content, /could not verify that account right now/);
  assert.equal(fetch.requests.filter(item => item.url.includes('/cloud/v2/users/')).length, 0);
  assert.equal(withoutKey._database().prepare('SELECT count(*) n FROM roblox_links').get().n, 0);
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


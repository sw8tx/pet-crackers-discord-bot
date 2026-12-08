'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  ChannelType, Collection, ComponentType, MessageFlags, PermissionsBitField, PermissionFlagsBits: P,
  createComponentBuilder, ModalBuilder,
} = require('../bot/node_modules/discord.js');
const { GAME_STATS_IDS: IDS, buildGameStatsPanel, buildGameStatsReply, buildStatsAbout,
  buildConnectGameModal, buildGameLink } = require('../bot/game-stats-content.cjs');
const { provisionGameStats, handleGameStatsInteraction, getConfiguredGame, parseGameInput, resolveGame,
  readGame, fetchJson, REFRESH_MS } = require('../bot/game-stats.cjs');

const GUILD = '100000000000000001';
const CHANNEL = '200000000000000001';
const BOT = '300000000000000001';
const ADMIN = '400000000000000001';
const MEMBER = '400000000000000002';
const ADMIN2 = '400000000000000003';
const PLACE = '123456789';
const UNIVERSE = '987654321';
const TIME = Date.parse('2026-12-07T21:40:00Z');
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
});
const clone = value => JSON.parse(JSON.stringify(value));
function components(payload) {
  const all = [];
  function walk(value) {
    const raw = value.toJSON?.() || value;
    all.push(raw);
    for (const child of raw.components || []) walk(child);
    if (raw.accessory) walk(raw.accessory);
  }
  for (const item of payload.components || []) walk(item);
  return all;
}
function content(payload) { return components(payload).filter(x => x.type === ComponentType.TextDisplay).map(x => x.content).join('\n'); }
function validateV2(payload, ephemeral = false) {
  assert.ok(Number(payload.flags) & MessageFlags.IsComponentsV2);
  if (ephemeral) assert.ok(Number(payload.flags) & MessageFlags.Ephemeral);
  assert.equal(payload.content, undefined);
  assert.equal(payload.embeds, undefined);
  assert.deepEqual(payload.allowedMentions.parse, []);
  for (const component of payload.components) createComponentBuilder(component).toJSON();
  const all = components(payload);
  assert.ok(all.length <= 40);
  assert.ok(all.filter(x => x.type === ComponentType.TextDisplay).reduce((sum, item) => sum + item.content.length, 0) <= 4000);
  assert.ok(!all.some(x => x.type === ComponentType.Container));
}
const statePath = env => path.join(env.dataDir, 'game-stats.json');
const readState = env => fs.readFile(statePath(env), 'utf8').then(JSON.parse);
const options = env => ({ dataDir: env.dataDir, now: () => env.clock, fetch: env.fetch });
const run = env => provisionGameStats(env.client, options(env));
const handle = (env, interaction) => handleGameStatsInteraction(interaction, options(env));

async function environment(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-game-stats-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const env = { dataDir, clock: TIME, sends: 0, edits: 0, requests: [], discordFetches: 0, authorityChecks: 0,
    administrators: new Set([ADMIN, ADMIN2]), sequence: 500000000000000000n };
  const me = { id: BOT, permissions: new PermissionsBitField([P.ViewChannel, P.SendMessages, P.ReadMessageHistory]) };
  const guild = { id: GUILD, ownerId: ADMIN, available: true, roles: { everyone: { id: GUILD } }, members: { me }, emojis: { cache: new Collection() } };
  guild.roles.everyone.guild = guild;
  guild.roles.everyone.permissions = new PermissionsBitField();
  guild.roles.cache = new Collection([[GUILD, guild.roles.everyone]]);
  guild.fetch = async () => {
    env.authorityChecks++;
    await env.beforeGuildFetch?.();
    if (env.authorityError) throw env.authorityError;
    return guild;
  };
  guild.roles.fetch = async () => guild.roles.cache;
  guild.members.fetch = async query => {
    assert.deepEqual(Object.keys(query).sort(), ['cache', 'force', 'user']);
    assert.equal(query.force, true);
    assert.equal(query.cache, false);
    await env.beforeMemberFetch?.(query);
    if (env.memberError) throw env.memberError;
    const member = { id: query.user, guild, user: { id: query.user, bot: false },
      permissions: new PermissionsBitField(env.administrators.has(query.user) ? [P.Administrator] : []) };
    await env.afterMemberFetch?.(query);
    return member;
  };
  const messages = new Collection();
  const channel = { id: CHANNEL, guildId: GUILD, type: ChannelType.GuildText, flags: { bitfield: 0n }, viewable: true,
    permissionsFor(subject) { return subject?.id === BOT ? me.permissions : new PermissionsBitField(env.private ? [] : [P.ViewChannel]); },
    messages: { cache: messages },
    async send(payload) {
      assert.equal(payload.enforceNonce, true);
      const state = JSON.parse(await fs.readFile(path.join(dataDir, 'game-stats-panel.json'), 'utf8'));
      assert.equal(state.sendAttempted, true);
      assert.equal(state.nonce, payload.nonce);
      validateV2(payload);
      env.sends++;
      const message = env.add(payload);
      if (env.loseSend) { env.loseSend = false; throw Object.assign(new Error('Lost response'), { code: 'ECONNRESET' }); }
      return message;
    },
  };
  env.add = payload => {
    const message = { id: (++env.sequence).toString(), author: { id: BOT, bot: true }, components: clone(payload.components),
      async edit(next) {
        validateV2(next);
        env.edits++;
        if (env.editError) throw env.editError;
        await env.beforeEdit?.();
        message.components = clone(next.components);
        return message;
      } };
    messages.set(message.id, message);
    return message;
  };
  channel.messages.fetch = async query => {
    env.discordFetches++;
    if (env.discordFetchError) throw env.discordFetchError;
    if (query.message) {
      if (env.nullSavedMessage) return null;
      if (!messages.has(query.message)) throw Object.assign(new Error('Unknown'), { code: 10008, status: 404 });
      return messages.get(query.message);
    }
    return new Collection([...messages].filter(([id]) => !query.before || BigInt(id) < BigInt(query.before))
      .sort(([a], [b]) => BigInt(a) > BigInt(b) ? -1 : 1).slice(0, query.limit));
  };
  guild.channels = { fetch: async id => { env.discordFetches++; return id === CHANNEL ? channel : null; } };
  env.client = { user: { id: BOT }, guilds: { cache: new Collection([[GUILD, guild]]) } };
  env.guild = guild;
  env.channel = channel;
  env.game = { id: Number(UNIVERSE), rootPlaceId: Number(PLACE), name: 'Pet Crackers', playing: 42, visits: 123456,
    favoritedCount: 1234, maxPlayers: 12 };
  env.fetch = async (url, opts) => {
    assert.equal(opts.method, 'GET');
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.credentials, 'omit');
    assert.deepEqual(opts.headers, { Accept: 'application/json', 'Accept-Encoding': 'identity' });
    assert.ok(opts.signal instanceof AbortSignal);
    env.requests.push(url);
    await env.beforeNetwork?.(url);
    if (env.networkError) throw env.networkError;
    if (env.responseOverride) return env.responseOverride(url);
    if (url.startsWith('https://apis.roblox.com/universes/v1/places/')) return json({ universeId: env.resolvedUniverse ?? Number(UNIVERSE) });
    if (url === 'https://games.roblox.com/v1/games?universeIds=' + UNIVERSE) return json({ data: [env.game] });
    assert.fail('Unexpected outbound URL: ' + url);
  };
  await fs.writeFile(path.join(dataDir, 'server-layout.json'), JSON.stringify({
    schema: 1, guildId: GUILD, categoryIds: {}, channelIds: { updates: CHANNEL }, completedVersion: null,
  }));
  return env;
}
function interaction(env, customId, changes = {}) {
  const calls = [];
  const value = {
    id: (++env.sequence).toString(), customId, guildId: GUILD, channelId: CHANNEL, client: env.client,
    user: { id: ADMIN, bot: false }, guild: env.guild, channel: env.channel, message: env.channel.messages.cache.first(),
    memberPermissions: new PermissionsBitField([P.Administrator]), deferred: false, replied: false, calls,
    isButton: () => !customId.startsWith(IDS.form), isModalSubmit: () => customId.startsWith(IDS.form),
    fields: { getTextInputValue: field => { assert.equal(field, 'game'); return PLACE; } },
    async showModal(modal) { assert.equal(this.deferred || this.replied, false); this.replied = true; calls.push({ method: 'modal', payload: modal.toJSON() }); },
    async deferReply(payload) { assert.equal(this.deferred || this.replied, false); assert.equal(payload.flags, MessageFlags.Ephemeral); this.deferred = true; calls.push({ method: 'defer', payload }); },
    async editReply(payload) { assert.equal(this.deferred, true); assert.equal(Number(payload.flags) & MessageFlags.Ephemeral, 0); validateV2(payload); calls.push({ method: 'edit', payload }); await env.beforePrivateEdit?.(this); },
    async reply(payload) { assert.equal(this.deferred || this.replied, false); validateV2(payload, true); this.replied = true; calls.push({ method: 'reply', payload }); },
    ...changes,
  };
  return value;
}
async function openForm(env, changes = {}) {
  const opened = interaction(env, IDS.connect, changes);
  assert.equal(await handle(env, opened), true);
  const modal = opened.calls.find(x => x.method === 'modal');
  assert.ok(modal, JSON.stringify(opened.calls));
  return { opened, customId: modal.payload.custom_id };
}
async function connectGame(env, value = PLACE, changes = {}) {
  const form = await openForm(env, changes);
  const submit = interaction(env, form.customId, { ...changes, fields: { getTextInputValue: () => value } });
  assert.equal(await handle(env, submit), true);
  return submit;
}

test('flat V2 statistics and native connection modal serialize through the real Discord SDK', () => {
  const state = { config: { rootPlaceId: PLACE }, snapshot: { universeId: UNIVERSE, rootPlaceId: PLACE,
    name: '**@everyone <script>**', playing: 42, visits: 123456, favorites: null, maxPlayers: 12, fetchedAt: TIME }, lastError: null };
  for (const payload of [buildGameStatsPanel({ state, timestamp: TIME }), buildGameStatsPanel({ state: { config: null } }),
    buildGameStatsReply({ state, timestamp: TIME }), buildStatsAbout(), buildGameLink('https://www.roblox.com/games/' + PLACE)]) validateV2(payload);
  const panel = buildGameStatsPanel({ state, timestamp: TIME });
  assert.match(content(panel), /Unavailable/);
  assert.doesNotMatch(content(panel), /@everyone/);
  assert.equal(components(panel).filter(x => x.custom_id).length, 4);
  const modal = buildConnectGameModal('a'.repeat(24)).toJSON();
  assert.equal(modal.components.length, 1);
  assert.equal(modal.components[0].type, ComponentType.Label);
  assert.equal(modal.components[0].component.type, ComponentType.TextInput);
  assert.deepEqual(new ModalBuilder(modal).toJSON(), modal);
});

test('accepts only canonical public Roblox game inputs and never treats Universe IDs as game URLs', () => {
  for (const input of [PLACE, '  ' + PLACE + '  ', 'https://www.roblox.com/games/' + PLACE + '/Pet-Crackers', 'https://roblox.com/games/' + PLACE]) assert.equal(parseGameInput(input), PLACE);
  for (const input of ['0', '01', '-1', '1e5', '9007199254740992', 'http://www.roblox.com/games/' + PLACE,
    'https://www.roblox.com.evil.example/games/' + PLACE, 'https://www.roblox.com@games.example/' + PLACE,
    'https://www.roblox.com/games/' + PLACE + '?privateServerLinkCode=secret', 'https://www.roblox.com/games/' + PLACE + '#private',
    'https://www.roblox.com:444/games/' + PLACE, 'https://create.roblox.com/dashboard/creations/experiences/' + PLACE]) {
    assert.throws(() => parseGameInput(input), { code: 'GAME_LINK_INVALID' }, input);
  }
});

test('unconfigured provision posts one truthful panel without external requests and respects later deletion', async t => {
  const env = await environment(t);
  const result = await run(env);
  assert.equal(result.status, 'complete');
  assert.equal(result.connected, false);
  assert.equal(env.requests.length, 0);
  assert.equal(env.sends, 1);
  assert.match(content(env.channel.messages.cache.first()), /Coming Soon/);
  assert.match(content(env.channel.messages.cache.first()), /Game will be available soon/);
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.sends, 1);
  assert.equal(env.edits, 0);
  env.channel.messages.cache.clear();
  assert.equal((await run(env)).code, 'MESSAGE_UNAVAILABLE');
  assert.equal(env.sends, 1);
});

test('public panel cannot be redirected by a private, missing or mismatched saved channel', async t => {
  const env = await environment(t);
  env.private = true;
  assert.equal((await run(env)).code, 'PRIVATE_CHANNEL_CONFLICT');
  assert.equal(env.sends, 0);
  env.private = false;
  const state = await readState(env);
  state.channelId = '200000000000000099';
  await fs.writeFile(statePath(env), JSON.stringify(state));
  assert.equal((await run(env)).code, 'GUILD_BINDING_CONFLICT');
  assert.equal(env.sends, 0);
});

test('a lost initial Discord panel response recovers the owned panel without another post', async t => {
  const env = await environment(t);
  env.loseSend = true;
  assert.equal((await run(env)).status, 'pending');
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.sends, 1);
});

test('only an administrator opens Connect Game; the modal needs no REST or public-data requests', async t => {
  const env = await environment(t);
  await run(env);
  const regular = interaction(env, IDS.connect, { user: { id: MEMBER, bot: false }, memberPermissions: new PermissionsBitField() });
  await handle(env, regular);
  assert.equal(regular.calls[0].method, 'reply');
  assert.match(content(regular.calls[0].payload), /Only current server administrators/);
  const fetches = env.discordFetches;
  const { opened } = await openForm(env);
  assert.equal(opened.calls[0].method, 'modal');
  assert.equal(env.discordFetches, fetches);
  assert.equal(env.requests.length, 0);
});

test('connection ACK comes before network requests, verifies exact IDs, persists config and exposes only verified game URL', async t => {
  const env = await environment(t);
  await run(env);
  const form = await openForm(env);
  const submit = interaction(env, form.customId);
  env.beforeNetwork = async () => assert.equal(submit.deferred, true);
  env.beforeGuildFetch = async () => assert.equal(submit.deferred, true);
  await handle(env, submit);
  const state = await readState(env);
  assert.deepEqual(state.config, { placeId: PLACE, universeId: UNIVERSE, rootPlaceId: PLACE, connectedBy: ADMIN, connectedAt: TIME });
  assert.equal(state.snapshot.playing, 42);
  assert.equal(state.snapshot.visits, 123456);
  assert.equal(state.configRevision, 1);
  assert.equal(env.requests.length, 2);
  const configured = await getConfiguredGame(env.client, options(env));
  assert.equal(configured.url, 'https://www.roblox.com/games/' + PLACE);
  const visit = interaction(env, IDS.visit);
  await handle(env, visit);
  assert.ok(JSON.stringify(visit.calls).includes(configured.url));
  assert.match(content(env.channel.messages.cache.first()), /42/);
});

test('uncertain initial modal and defer responses never trigger a second acknowledgement or connect the game', async t => {
  const env = await environment(t);
  await run(env);
  const lostModal = interaction(env, IDS.connect, {
    async showModal() { this.calls.push({ method: 'modal-attempt' }); throw new Error('Response lost'); },
  });
  await handle(env, lostModal);
  assert.deepEqual(lostModal.calls.map(call => call.method), ['modal-attempt']);
  assert.equal((await readState(env)).config, null);

  const form = await openForm(env);
  const savedFormPath = path.join(env.dataDir, 'game-stats', 'forms', ADMIN + '.json');
  const originalForm = await fs.readFile(savedFormPath, 'utf8');
  const lostDefer = interaction(env, form.customId, {
    async deferReply() { this.calls.push({ method: 'defer-attempt' }); throw new Error('Response lost'); },
  });
  await handle(env, lostDefer);
  assert.deepEqual(lostDefer.calls.map(call => call.method), ['defer-attempt']);
  assert.equal(await fs.readFile(savedFormPath, 'utf8'), originalForm);
  assert.equal((await readState(env)).config, null);
  assert.equal(env.requests.length, 0);
});

test('forms bind actor, source, expiry and config revision; replay and revoked administrator rights cannot reconnect', async t => {
  for (const kind of ['actor', 'source', 'expiry', 'revoked']) {
    const env = await environment(t);
    await run(env);
    const form = await openForm(env);
    const submit = interaction(env, form.customId);
    if (kind === 'actor') submit.user = { id: ADMIN2, bot: false };
    if (kind === 'source') submit.message = { ...submit.message, id: '500000000000000099' };
    if (kind === 'expiry') env.clock += FORM_TTL_FOR_TEST;
    if (kind === 'revoked') { env.guild.ownerId = ADMIN2; submit.memberPermissions = new PermissionsBitField(); }
    await handle(env, submit);
    assert.equal((await readState(env)).config, null, kind);
    assert.equal(env.requests.length, 0, kind);
  }
  const env = await environment(t);
  await run(env);
  const completed = await connectGame(env);
  const priorRequests = env.requests.length;
  const replay = interaction(env, completed.customId);
  await handle(env, replay);
  assert.equal(env.requests.length, priorRequests);
  assert.equal((await readState(env)).configRevision, 1);
});
const FORM_TTL_FOR_TEST = 15 * 60 * 1000;

test('a newer verified connection invalidates another administrator’s old open replacement form', async t => {
  const env = await environment(t);
  await run(env);
  const older = await openForm(env, { user: { id: ADMIN2, bot: false } });
  await connectGame(env);
  const oldSubmit = interaction(env, older.customId, { user: { id: ADMIN2, bot: false } });
  await handle(env, oldSubmit);
  assert.equal((await readState(env)).configRevision, 1);
  assert.equal(env.requests.length, 2);
  assert.match(content(oldSubmit.calls.at(-1).payload), /newer game connection/);
});

test('automatic and manual refresh share a persisted two-minute cooldown even across restart', async t => {
  const env = await environment(t);
  await run(env);
  await connectGame(env);
  const initialEdits = env.edits;
  for (let i = 0; i < 5; i++) await handle(env, interaction(env, IDS.refresh));
  await run(env);
  assert.equal(env.requests.length, 2);
  assert.equal(env.edits, initialEdits);
  env.clock += REFRESH_MS;
  env.game.playing = 77;
  await Promise.all([run(env), handle(env, interaction(env, IDS.refresh)), handle(env, interaction(env, IDS.refresh))]);
  assert.equal(env.requests.length, 3);
  assert.equal((await readState(env)).snapshot.playing, 77);
  assert.match(content(env.channel.messages.cache.first()), /77/);
});

test('a backward clock correction refreshes once and preserves the shared cooldown even if the request fails', async t => {
  const env = await environment(t);
  await run(env);
  await connectGame(env);
  env.clock -= 60 * 60 * 1000;
  env.networkError = new Error('Temporary Roblox outage');
  assert.equal((await run(env)).code, 'ROBLOX_UNAVAILABLE');
  let state = await readState(env);
  assert.equal(env.requests.length, 3);
  assert.equal(state.lastAttemptAt, env.clock);
  assert.equal(state.nextFetchAt, env.clock + REFRESH_MS);
  assert.equal(state.snapshot.fetchedAt, TIME);
  const panel = content(env.channel.messages.cache.first());
  assert.match(panel, /Last known values/);
  assert.doesNotMatch(panel, new RegExp('<t:' + Math.floor(TIME / 1000)));
  await Promise.all([run(env), handle(env, interaction(env, IDS.refresh))]);
  assert.equal(env.requests.length, 3, 'A future saved snapshot must not bypass backoff on every click.');
  env.networkError = null;
  env.clock += REFRESH_MS;
  env.game.playing = 77;
  await run(env);
  state = await readState(env);
  assert.equal(env.requests.length, 4);
  assert.equal(state.snapshot.playing, 77);
  assert.equal(state.snapshot.fetchedAt, env.clock);
  assert.equal(state.lastError, null);
  assert.doesNotMatch(content(env.channel.messages.cache.first()), /Last known values/);
});

test('a future-dated saved snapshot is labelled as last known values without claiming a future successful check', () => {
  const state = { config: { rootPlaceId: PLACE }, snapshot: { universeId: UNIVERSE, rootPlaceId: PLACE,
    name: 'Pet Crackers', playing: 42, visits: 123456, favorites: 1234, maxPlayers: 12, fetchedAt: TIME + 3600000 }, lastError: null };
  for (const payload of [buildGameStatsPanel({ state, timestamp: TIME }), buildGameStatsReply({ state, timestamp: TIME })]) {
    validateV2(payload);
    assert.match(content(payload), /Last known values/);
    assert.doesNotMatch(content(payload), /<t:/);
    assert.match(content(payload), /42/);
  }
});

test('failed refresh preserves the real snapshot, marks it stale and backs off instead of publishing zero', async t => {
  const env = await environment(t);
  await run(env);
  await connectGame(env);
  env.clock += REFRESH_MS;
  env.networkError = new Error('Temporary Roblox outage');
  assert.equal((await run(env)).code, 'ROBLOX_UNAVAILABLE');
  let state = await readState(env);
  assert.equal(state.snapshot.playing, 42);
  assert.equal(state.snapshot.fetchedAt, TIME);
  assert.match(content(env.channel.messages.cache.first()), /Last known values/);
  await run(env);
  assert.equal(env.requests.length, 3);
  env.clock += REFRESH_MS;
  await run(env);
  state = await readState(env);
  assert.equal(state.nextFetchAt, env.clock + REFRESH_MS * 2);
  env.networkError = null;
  env.clock = state.nextFetchAt;
  env.game.playing = 0;
  await run(env);
  state = await readState(env);
  assert.equal(state.snapshot.playing, 0, 'An actual zero returned by Roblox is valid.');
  assert.equal(state.lastError, null);
  assert.doesNotMatch(content(env.channel.messages.cache.first()), /Last known values/);
});

test('wrong universe, changed root place, malformed metrics and absent data never replace saved values', async t => {
  const env = await environment(t);
  await run(env);
  await connectGame(env);
  for (const change of [ { id: 8 }, { rootPlaceId: 7 }, { playing: -1 }, { playing: '12' }, { visits: 0.1 }, { favoritedCount: Infinity } ]) {
    const prior = { ...env.game };
    env.game = { ...env.game, ...change };
    env.clock = (await readState(env)).nextFetchAt;
    await run(env);
    assert.equal((await readState(env)).snapshot.playing, 42);
    env.game = prior;
  }
  env.clock = (await readState(env)).nextFetchAt;
  env.responseOverride = () => json({ data: [] });
  assert.equal((await run(env)).code, 'GAME_NOT_AVAILABLE');
  assert.equal((await readState(env)).snapshot.visits, 123456);
});

test('unknown optional metrics stay unavailable and incorrect game IDs are rejected at initial connect', async t => {
  const env = await environment(t);
  delete env.game.favoritedCount;
  delete env.game.maxPlayers;
  await run(env);
  await connectGame(env);
  assert.equal((await readState(env)).snapshot.favorites, null);
  assert.equal((await readState(env)).snapshot.maxPlayers, null);
  assert.match(content(env.channel.messages.cache.first()), /Unavailable/);
  const old = await readState(env);
  env.game.id = 123;
  env.clock += REFRESH_MS;
  await connectGame(env);
  assert.deepEqual((await readState(env)).config, old.config);
  assert.equal((await readState(env)).configRevision, old.configRevision);
});

test('network helper rejects redirects, oversized bodies, non-JSON, bad statuses, untrusted origins and credential leakage', async () => {
  let calls = 0;
  const url = 'https://games.roblox.com/v1/games?universeIds=' + UNIVERSE;
  for (const invalid of ['http://games.roblox.com/v1/games?universeIds=' + UNIVERSE,
    'https://evil.example/roblox', 'https://games.roblox.com/v1/games?universeIds=1&token=secret',
    'https://apis.roblox.com/universes/v1/places/123/universe#fragment']) {
    await assert.rejects(fetchJson(invalid, { fetch: async () => { calls++; } }), { code: 'GAME_LINK_INVALID' });
  }
  assert.equal(calls, 0);
  const scenarios = [
    [() => json({}, 302), 'ROBLOX_UNAVAILABLE'],
    [() => Object.defineProperty(json({}), 'redirected', { value: true }), 'ROBLOX_RESPONSE_INVALID'],
    [() => json({}, 429), 'ROBLOX_RATE_LIMITED'],
    [() => json({}, 403), 'GAME_NOT_AVAILABLE'],
    [() => json({}, 500), 'ROBLOX_UNAVAILABLE'],
    [() => json({}, 200, { 'content-length': '999999' }), 'ROBLOX_RESPONSE_TOO_LARGE'],
    [() => new Response('x'.repeat(131073), { headers: { 'content-type': 'application/json' } }), 'ROBLOX_RESPONSE_TOO_LARGE'],
    [() => new Response('not json', { headers: { 'content-type': 'application/json' } }), 'ROBLOX_RESPONSE_INVALID'],
    [() => new Response('{}', { headers: { 'content-type': 'text/html' } }), 'ROBLOX_RESPONSE_INVALID'],
  ];
  for (const [factory, code] of scenarios) await assert.rejects(fetchJson(url, { fetch: async (target, opts) => {
    assert.equal(target, url);
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.credentials, 'omit');
    assert.deepEqual(Object.keys(opts.headers).sort(), ['Accept', 'Accept-Encoding']);
    return factory();
  } }), { code });
});

test('the public API deadline aborts a hung request without extending the configured timeout', async () => {
  const keepAlive = setInterval(() => {}, 20);
  try {
    await assert.rejects(fetchJson('https://games.roblox.com/v1/games?universeIds=' + UNIVERSE, {
      requestTimeoutMs: 15,
      fetch: async (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true })),
    }), { code: 'ROBLOX_TIMEOUT' });
    await assert.rejects(fetchJson('https://games.roblox.com/v1/games?universeIds=' + UNIVERSE, { requestTimeoutMs: 60000 }), { code: 'STATE_INVALID' });
  } finally { clearInterval(keepAlive); }
});

test('failed public rendering does not lose a successful connection and later provisioning repairs it', async t => {
  const env = await environment(t);
  await run(env);
  env.editError = new Error('Discord unavailable');
  const submit = await connectGame(env);
  assert.equal((await readState(env)).configRevision, 1);
  assert.match(content(submit.calls.at(-1).payload), /Game connected/);
  env.editError = null;
  assert.equal((await run(env)).status, 'complete');
  assert.match(content(env.channel.messages.cache.first()), /42/);
  assert.equal(env.sends, 1);
});

test('a slow Roblox request never blocks another administrator opening the initial modal', async t => {
  const env = await environment(t);
  await run(env);
  let release;
  let started;
  const startedPromise = new Promise(resolve => { started = resolve; });
  env.beforeNetwork = async () => { started(); await new Promise(resolve => { release = resolve; }); env.beforeNetwork = null; };
  const form = await openForm(env);
  const pending = handle(env, interaction(env, form.customId));
  await startedPromise;
  const other = await openForm(env, { user: { id: ADMIN2, bot: false } });
  assert.equal(other.opened.calls[0].method, 'modal');
  release();
  await pending;
});

test('delayed private refresh cannot overwrite the public panel after a newer verified connection snapshot', async t => {
  const env = await environment(t);
  await run(env);
  await connectGame(env);
  let release;
  let started;
  const startedPromise = new Promise(resolve => { started = resolve; });
  const refresh = interaction(env, IDS.refresh);
  env.beforePrivateEdit = async item => {
    if (item === refresh) { started(); await new Promise(resolve => { release = resolve; }); }
  };
  const pending = handle(env, refresh);
  await startedPromise;
  env.game.playing = 900;
  env.clock += REFRESH_MS;
  await connectGame(env);
  assert.match(content(env.channel.messages.cache.first()), /900/);
  release();
  await pending;
  assert.match(content(env.channel.messages.cache.first()), /900/);
});

test('corrupt saved state is preserved and cannot start requests or reset a game connection', async t => {
  const env = await environment(t);
  await run(env);
  await fs.writeFile(statePath(env), '{broken');
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.equal(await fs.readFile(statePath(env), 'utf8'), '{broken');
  assert.equal(env.requests.length, 0);
  assert.equal(await getConfiguredGame(env.client, options(env)), null);
});

test('a missing game index with a surviving panel cannot silently forget a verified connection', async t => {
  const env = await environment(t);
  await run(env);
  await connectGame(env);
  const requests = env.requests.length;
  const edits = env.edits;
  const panel = await fs.readFile(path.join(env.dataDir, 'game-stats-panel.json'), 'utf8');
  await fs.unlink(statePath(env));
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.equal(env.requests.length, requests);
  assert.equal(env.edits, edits);
  assert.equal(env.sends, 1);
  assert.equal(await fs.readFile(path.join(env.dataDir, 'game-stats-panel.json'), 'utf8'), panel);
  await assert.rejects(fs.access(statePath(env)), { code: 'ENOENT' });
  assert.equal(await getConfiguredGame(env.client, options(env)), null);
});

test('fresh administrator and public source checks reject stale preflight authority before any Roblox request', async t => {
  for (const change of ['revoked', 'member-missing', 'authority-unavailable', 'private', 'deleted']) {
    const env = await environment(t);
    await run(env);
    const form = await openForm(env);
    const submit = interaction(env, form.customId);
    if (change === 'revoked') { env.guild.ownerId = ADMIN2; env.administrators.delete(ADMIN); }
    if (change === 'member-missing') env.memberError = { code: 10007, status: 404 };
    if (change === 'authority-unavailable') env.authorityError = new Error('Offline');
    if (change === 'private') env.private = true;
    if (change === 'deleted') env.channel.messages.cache.clear();
    await handle(env, submit);
    assert.equal(env.requests.length, 0, change);
    const state = await readState(env);
    assert.equal(state.config, null, change);
    assert.equal(state.requestBudget, undefined, 'A rejected preflight has not spent a Roblox attempt.');
    assert.equal(submit.calls[0].method, 'defer');
    assert.doesNotMatch(content(submit.calls.at(-1).payload), /Game connected/);
  }
});

test('connection rechecks authority, source, expiry, nonce and revision after Roblox without replacing saved values', async t => {
  for (const change of ['revoked', 'authority-unavailable', 'private', 'deleted', 'edited', 'expiry', 'new-form', 'revision']) {
    const env = await environment(t);
    await run(env);
    await connectGame(env);
    env.clock += REFRESH_MS;
    let preserved = await readState(env);
    env.game.playing = 99;
    const form = await openForm(env);
    const submit = interaction(env, form.customId);
    env.beforeNetwork = async url => {
      if (!url.startsWith('https://games.roblox.com/')) return;
      env.beforeNetwork = null;
      if (change === 'revoked') { env.guild.ownerId = ADMIN2; env.administrators.delete(ADMIN); }
      if (change === 'authority-unavailable') env.authorityError = new Error('Offline');
      if (change === 'private') env.private = true;
      if (change === 'deleted') env.channel.messages.cache.clear();
      if (change === 'edited') env.channel.messages.cache.first().components = [];
      if (change === 'expiry') env.clock += FORM_TTL_FOR_TEST;
      if (change === 'new-form') await openForm(env);
      if (change === 'revision') {
        const current = await readState(env);
        current.configRevision++;
        await fs.writeFile(statePath(env), JSON.stringify(current));
        preserved = current;
      }
    };
    await handle(env, submit);
    const state = await readState(env);
    assert.equal(env.requests.length, 4, change);
    assert.deepEqual(state.config, preserved.config, change);
    assert.deepEqual(state.snapshot, preserved.snapshot, change);
    assert.equal(state.configRevision, preserved.configRevision, change);
    assert.doesNotMatch(content(submit.calls.at(-1).payload), /Game connected/, change);
  }
});

test('a source changed during the final administrator lookup is rechecked before a connection commits', async t => {
  for (const change of ['private', 'deleted']) {
    const env = await environment(t);
    await run(env);
    const form = await openForm(env);
    const submit = interaction(env, form.customId);
    env.afterMemberFetch = async () => {
      if (env.authorityChecks !== 2) return;
      if (change === 'private') env.private = true;
      else env.channel.messages.cache.clear();
    };
    await handle(env, submit);
    assert.equal((await readState(env)).config, null, change);
    assert.equal(env.requests.length, 2, change);
    assert.doesNotMatch(content(submit.calls.at(-1).payload), /Game connected/);
  }
});

test('a same-actor newer form opens while authority waits and prevents the older attempt from reaching Roblox', { timeout: 3000 }, async t => {
  const env = await environment(t);
  await run(env);
  const old = await openForm(env);
  let release;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  env.beforeGuildFetch = async () => {
    env.beforeGuildFetch = null;
    entered();
    await new Promise(resolve => { release = resolve; });
  };
  const submit = interaction(env, old.customId);
  const pending = handle(env, submit);
  await started;
  t.after(() => release?.());
  const replacement = await openForm(env);
  assert.notEqual(replacement.customId, old.customId);
  release();
  await pending;
  assert.equal(env.requests.length, 0);
  assert.equal((await readState(env)).config, null);
  assert.match(content(submit.calls.at(-1).payload), /form expired/);
});

test('connection attempts share one persisted server-wide cooldown across actors, new forms and restart', async t => {
  const env = await environment(t);
  await run(env);
  env.responseOverride = () => json({}, 404);
  await connectGame(env);
  assert.equal(env.requests.length, 1);
  let state = await readState(env);
  assert.equal(state.requestBudget.connectAttemptAt, TIME);
  assert.equal(state.requestBudget.connectNextAt, TIME + REFRESH_MS);
  const failures = await Promise.all([
    connectGame(env), connectGame(env, PLACE, { user: { id: ADMIN2, bot: false } }),
  ]);
  for (const submit of failures) assert.match(content(submit.calls.at(-1).payload), /one attempt every 2 minutes/);
  assert.equal(env.requests.length, 1);
  const freshClient = { user: { id: BOT }, guilds: { cache: new Collection([[GUILD, env.guild]]) } };
  env.client = freshClient;
  await run(env);
  env.clock += REFRESH_MS - 1;
  await connectGame(env, PLACE, { user: { id: ADMIN2, bot: false } });
  assert.equal(env.requests.length, 1);
  env.clock++;
  env.responseOverride = null;
  await connectGame(env, PLACE, { user: { id: ADMIN2, bot: false } });
  state = await readState(env);
  assert.equal(env.requests.length, 3);
  assert.equal(state.config.connectedBy, ADMIN2);
  assert.equal(state.requestBudget.connectAttemptAt, TIME + REFRESH_MS);
});

test('invalid Roblox data and failed network attempts spend the connection budget without consuming the form', async t => {
  for (const change of ['network', 'invalid-game']) {
    const env = await environment(t);
    await run(env);
    const form = await openForm(env);
    if (change === 'network') env.networkError = new Error('Offline');
    else env.resolvedUniverse = 0;
    const submit = interaction(env, form.customId);
    await handle(env, submit);
    const state = await readState(env);
    assert.equal(state.config, null);
    assert.equal(state.requestBudget.connectNextAt, TIME + REFRESH_MS);
    const saved = JSON.parse(await fs.readFile(path.join(env.dataDir, 'game-stats', 'forms', ADMIN + '.json'), 'utf8'));
    assert.equal(saved.usedAt, null);
    assert.equal(env.requests.length, 1);
    env.networkError = null;
    delete env.resolvedUniverse;
    env.clock += REFRESH_MS;
    const retried = interaction(env, form.customId);
    await handle(env, retried);
    assert.equal((await readState(env)).configRevision, 1);
    assert.equal(env.requests.length, 3);
    assert.match(content(retried.calls.at(-1).payload), /Game connected/);
  }
});

test('automatic polling cannot starve a valid connection attempt and both lanes remain bounded', async t => {
  const env = await environment(t);
  await run(env);
  await connectGame(env);
  env.clock += REFRESH_MS;
  await run(env);
  assert.equal(env.requests.length, 3);
  await connectGame(env, PLACE, { user: { id: ADMIN2, bot: false } });
  assert.equal(env.requests.length, 5, 'One poll GET and one two-GET validation may run in this window.');
  await Promise.all([run(env), handle(env, interaction(env, IDS.refresh)), connectGame(env)]);
  assert.equal(env.requests.length, 5);
});

test('a Roblox rate limit in either lane persists a shared backoff across new forms and automatic refreshes', async t => {
  for (const lane of ['poll', 'connect']) {
    const env = await environment(t);
    await run(env);
    await connectGame(env);
    const before = await readState(env);
    env.clock += REFRESH_MS;
    env.responseOverride = () => json({}, 429);
    if (lane === 'poll') await run(env);
    else await connectGame(env, PLACE, { user: { id: ADMIN2, bot: false } });
    const limited = await readState(env);
    assert.equal(limited.requestBudget.rateLimitUntil, env.clock + REFRESH_MS);
    assert.equal(limited.requestBudget.rateLimitFailures, 1);
    assert.deepEqual(limited.config, before.config);
    assert.deepEqual(limited.snapshot, before.snapshot);
    const count = env.requests.length;
    env.responseOverride = null;
    await Promise.all([run(env), handle(env, interaction(env, IDS.refresh)), connectGame(env)]);
    assert.equal(env.requests.length, count, lane);
    env.clock = limited.requestBudget.rateLimitUntil;
    await connectGame(env);
    const recovered = await readState(env);
    assert.equal(env.requests.length, count + 2);
    assert.equal(recovered.requestBudget.rateLimitUntil, 0);
    assert.equal(recovered.requestBudget.rateLimitFailures, 0);
    assert.equal(recovered.configRevision, before.configRevision + 1);
  }
});

test('repeated Roblox rate limits increase a capped shared delay even when actors switch request lanes', async t => {
  const env = await environment(t);
  await run(env);
  await connectGame(env);
  env.clock += REFRESH_MS;
  env.responseOverride = () => json({}, 429);
  for (let attempt = 1; attempt <= 7; attempt++) {
    if (attempt % 2) await connectGame(env);
    else await run(env);
    const state = await readState(env);
    assert.equal(state.requestBudget.rateLimitFailures, Math.min(6, attempt));
    assert.equal(state.requestBudget.rateLimitUntil - env.clock, Math.min(900000, REFRESH_MS * 2 ** (Math.min(6, attempt) - 1)));
    const count = env.requests.length;
    await Promise.all([run(env), connectGame(env, PLACE, { user: { id: ADMIN2, bot: false } })]);
    assert.equal(env.requests.length, count);
    env.clock = state.requestBudget.rateLimitUntil;
  }
});

test('clock correction rebases persisted connection and shared rate-limit gates once without bypass', async t => {
  const env = await environment(t);
  await run(env);
  env.responseOverride = () => json({}, 429);
  await connectGame(env);
  env.clock -= 3600000;
  const corrected = env.clock;
  await connectGame(env);
  let state = await readState(env);
  assert.equal(env.requests.length, 1);
  assert.equal(state.requestBudget.connectNextAt, corrected + REFRESH_MS);
  assert.equal(state.requestBudget.rateLimitUntil, corrected + REFRESH_MS);
  env.clock += 1000;
  await connectGame(env);
  state = await readState(env);
  assert.equal(state.requestBudget.connectNextAt, corrected + REFRESH_MS);
  assert.equal(state.requestBudget.rateLimitUntil, corrected + REFRESH_MS);
  assert.equal(env.requests.length, 1);
  env.clock = corrected + REFRESH_MS;
  env.responseOverride = null;
  await connectGame(env);
  assert.equal((await readState(env)).configRevision, 1);
});

test('a malformed present request budget is preserved and blocks requests instead of resetting limits', async t => {
  for (const invalid of [null, {}, { schema: 1, connectAttemptAt: TIME, connectNextAt: TIME,
    rateLimitedAt: null, rateLimitUntil: 0, rateLimitFailures: 0 }]) {
    const env = await environment(t);
    await run(env);
    const form = await openForm(env);
    const state = await readState(env);
    state.requestBudget = invalid;
    const bytes = JSON.stringify(state);
    await fs.writeFile(statePath(env), bytes);
    assert.equal((await run(env)).code, 'STATE_INVALID');
    await handle(env, interaction(env, form.customId));
    assert.equal(await fs.readFile(statePath(env), 'utf8'), bytes);
    assert.equal(env.requests.length, 0);
  }
});

test('failed attempt reservation reaches no API and a lost form-consumption write cannot undo a committed connection', async t => {
  const env = await environment(t);
  await run(env);
  const form = await openForm(env);
  const formFilename = path.join(env.dataDir, 'game-stats', 'forms', ADMIN + '.json');
  const originalRename = fs.rename;
  let failReservation = true;
  let failConsumption = false;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (failReservation && to === statePath(env)) throw Object.assign(new Error('Cannot persist attempt'), { code: 'EIO' });
    if (failConsumption && to === formFilename) throw Object.assign(new Error('Cannot mark form used'), { code: 'EIO' });
    return originalRename(from, to);
  });
  await handle(env, interaction(env, form.customId));
  assert.equal(env.requests.length, 0);
  assert.equal((await readState(env)).requestBudget, undefined);
  failReservation = false;
  failConsumption = true;
  const submit = interaction(env, form.customId);
  await handle(env, submit);
  assert.equal((await readState(env)).configRevision, 1);
  assert.equal(JSON.parse(await fs.readFile(formFilename, 'utf8')).usedAt, null);
  assert.match(content(submit.calls.at(-1).payload), /Game connected/);
  failConsumption = false;
  await handle(env, interaction(env, form.customId));
  assert.equal(env.requests.length, 2);
  assert.equal((await readState(env)).configRevision, 1);
});

test('a failed configuration commit preserves the previous game and leaves only the durable attempt reservation', async t => {
  const env = await environment(t);
  await run(env);
  await connectGame(env);
  const previous = await readState(env);
  env.clock += REFRESH_MS;
  env.game.playing = 88;
  const form = await openForm(env);
  const originalRename = fs.rename;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (to === statePath(env)) {
      const candidate = JSON.parse(await fs.readFile(from, 'utf8'));
      if (candidate.configRevision === previous.configRevision + 1) throw Object.assign(new Error('Commit unavailable'), { code: 'EIO' });
    }
    return originalRename(from, to);
  });
  const submit = interaction(env, form.customId);
  await handle(env, submit);
  const current = await readState(env);
  assert.deepEqual(current.config, previous.config);
  assert.deepEqual(current.snapshot, previous.snapshot);
  assert.equal(current.configRevision, previous.configRevision);
  assert.equal(current.requestBudget.connectAttemptAt, env.clock);
  assert.equal(current.requestBudget.connectNextAt, env.clock + REFRESH_MS);
  const saved = JSON.parse(await fs.readFile(path.join(env.dataDir, 'game-stats', 'forms', ADMIN + '.json'), 'utf8'));
  assert.equal(saved.usedAt, null);
  assert.doesNotMatch(content(submit.calls.at(-1).payload), /Game connected/);
  const count = env.requests.length;
  await handle(env, interaction(env, form.customId));
  assert.equal(env.requests.length, count);
});

test('a public source changed during its last message read blocks external attempts and connection commits', async t => {
  for (const phase of ['preflight', 'commit']) for (const change of ['private', 'deleted']) {
    await t.test(phase + '/' + change, async subtest => {
      const env = await environment(subtest);
      await run(env);
      await connectGame(env);
      const previous = await readState(env);
      env.clock += REFRESH_MS;
      env.game.playing = 777;
      const form = await openForm(env);
      const fetch = env.channel.messages.fetch;
      let exactReads = 0;
      env.channel.messages.fetch = async query => {
        const message = await fetch(query);
        if (query.message && ++exactReads === (phase === 'preflight' ? 1 : 2)) {
          if (change === 'private') env.private = true;
          else env.guild.channels.fetch = async () => null;
        }
        return message;
      };
      const submit = interaction(env, form.customId);
      await handle(env, submit);
      const current = await readState(env);
      assert.equal(env.requests.length, phase === 'preflight' ? 2 : 4, phase + '/' + change);
      assert.deepEqual(current.config, previous.config, phase + '/' + change);
      assert.deepEqual(current.snapshot, previous.snapshot, phase + '/' + change);
      assert.equal(current.configRevision, previous.configRevision, phase + '/' + change);
      if (phase === 'preflight') assert.deepEqual(current.requestBudget, previous.requestBudget);
      assert.doesNotMatch(content(submit.calls.at(-1).payload), /Game connected/);
      const saved = JSON.parse(await fs.readFile(path.join(env.dataDir, 'game-stats', 'forms', ADMIN + '.json'), 'utf8'));
      assert.equal(saved.usedAt, null);
    });
  }
});

test('a lost success-reply response cannot replace a durable connection with a misleading failure notice', async t => {
  const env = await environment(t);
  await run(env);
  const form = await openForm(env);
  let lost = false;
  env.beforePrivateEdit = async () => {
    if (lost) return;
    lost = true;
    throw Object.assign(new Error('Private response accepted before transport loss'), { code: 'ECONNRESET' });
  };
  const submit = interaction(env, form.customId);
  await handle(env, submit);
  assert.equal(lost, true);
  assert.equal((await readState(env)).configRevision, 1);
  assert.equal(env.requests.length, 2);
  assert.match(content(env.channel.messages.cache.first()), /42/);
  const replies = submit.calls.filter(call => call.method === 'edit');
  assert.equal(replies.length, 1, 'An already sent success must not be overwritten with a false failure.');
  assert.match(content(replies[0].payload), /Game connected/);
  assert.doesNotMatch(content(replies[0].payload), /could not be checked|PRIVATE|ECONNRESET/);
  await handle(env, interaction(env, form.customId));
  assert.equal((await readState(env)).configRevision, 1);
  assert.equal(env.requests.length, 2);
});

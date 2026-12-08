'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const {
  dataDirectory, readJson, writeJson, lock, problem, safeCode, snowflake, nonce, object, now,
  loadLayout, getPublicChannel, isOwnedMessage, fetchOwnedMessage, ensurePublicPanel,
} = require('./community-core.cjs');
const { readEmojiIds } = require('./community-theme.cjs');
const { assertCurrentAdministrator } = require('./admin-authority.cjs');
const {
  GAME_STATS_VERSION: VERSION, GAME_STATS_IDS: IDS, CLOCK_SKEW_TOLERANCE_MS, buildGameStatsPanel, buildGameStatsReply,
  buildStatsAbout, buildConnectGameModal, buildStatsNotice, buildGameLink,
} = require('./game-stats-content.cjs');

const PANEL_IDS = [IDS.refresh, IDS.about, IDS.connect, IDS.visit];
const REFRESH_MS = 120000;
const MAX_BACKOFF_MS = 15 * 60 * 1000;
const FORM_TTL = 15 * 60 * 1000;
const MAX_RESPONSE_BYTES = 128 * 1024;
const FETCH_TIMEOUT_MS = 10000;
const EXTRA_CODES = ['GAME_LINK_INVALID', 'GAME_NOT_AVAILABLE', 'GAME_DATA_INVALID', 'GAME_BINDING_CHANGED',
  'ROBLOX_UNAVAILABLE', 'ROBLOX_RATE_LIMITED', 'ROBLOX_RESPONSE_TOO_LARGE', 'ROBLOX_RESPONSE_INVALID',
  'ROBLOX_TIMEOUT', 'FORM_INVALID', 'FORM_EXPIRED', 'ACTION_FORBIDDEN', 'CONFIG_CHANGED',
  'CONNECT_RATE_LIMITED', 'ADMIN_REQUIRED', 'ADMIN_STATE_UNCERTAIN'];
const statePath = dir => path.join(dir, 'game-stats.json');
const panelPath = dir => path.join(dir, 'game-stats-panel.json');
const stateLock = dir => dir + ':game-stats-state';
const refreshLock = dir => dir + ':game-stats-refresh';
function timestamp(value) { return Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000; }
function robloxId(value) {
  const result = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  return typeof result === 'string' && /^[1-9][0-9]{0,15}$/.test(result) && Number.isSafeInteger(Number(result)) ? result : null;
}
function parseGameInput(value) {
  if (typeof value !== 'string' || value.length > 300) throw problem('GAME_LINK_INVALID');
  const input = value.trim();
  if (robloxId(input)) return input;
  let url;
  try { url = new URL(input); } catch { throw problem('GAME_LINK_INVALID'); }
  if (url.protocol !== 'https:' || !['www.roblox.com', 'roblox.com'].includes(url.hostname) ||
      url.username || url.password || url.port || url.search || url.hash) throw problem('GAME_LINK_INVALID');
  const match = /^\/games\/([1-9][0-9]{0,15})(?:\/[A-Za-z0-9._~!$&'()+,;=:@%-]*)?\/?$/.exec(url.pathname);
  if (!match || !robloxId(match[1])) throw problem('GAME_LINK_INVALID');
  return match[1];
}
function formPath(dir, userId) {
  if (!snowflake(userId)) throw problem('FORM_INVALID');
  return path.join(dir, 'game-stats', 'forms', userId + '.json');
}
function validateConfig(config) {
  if (!object(config) || !['placeId', 'universeId', 'rootPlaceId'].every(key => robloxId(config[key]) === config[key]) ||
      !snowflake(config.connectedBy) || !timestamp(config.connectedAt)) throw problem('STATE_INVALID');
  return config;
}
function validMetric(value, nullable = false) { return (nullable && value === null) || (Number.isSafeInteger(value) && value >= 0); }
function backoff(failures) { return Math.min(MAX_BACKOFF_MS, REFRESH_MS * 2 ** (failures - 1)); }
function deadline(at, duration) {
  const result = at + duration;
  if (!timestamp(result)) throw problem('STATE_INVALID');
  return result;
}
function emptyRequestBudget() {
  return { schema: 1, connectAttemptAt: null, connectNextAt: 0, rateLimitedAt: null, rateLimitUntil: 0, rateLimitFailures: 0 };
}
function validateRequestBudget(budget) {
  const keys = ['schema', 'connectAttemptAt', 'connectNextAt', 'rateLimitedAt', 'rateLimitUntil', 'rateLimitFailures'];
  if (!object(budget) || Object.keys(budget).length !== keys.length || !keys.every(key => Object.hasOwn(budget, key)) ||
      budget.schema !== 1 || (budget.connectAttemptAt !== null && !timestamp(budget.connectAttemptAt)) ||
      !timestamp(budget.connectNextAt) || (budget.rateLimitedAt !== null && !timestamp(budget.rateLimitedAt)) ||
      !timestamp(budget.rateLimitUntil) || !Number.isInteger(budget.rateLimitFailures) ||
      budget.rateLimitFailures < 0 || budget.rateLimitFailures > 6) throw problem('STATE_INVALID');
  if (budget.connectAttemptAt === null ? budget.connectNextAt !== 0
    : budget.connectNextAt !== deadline(budget.connectAttemptAt, REFRESH_MS)) throw problem('STATE_INVALID');
  if (budget.rateLimitFailures === 0 ? budget.rateLimitedAt !== null || budget.rateLimitUntil !== 0
    : budget.rateLimitedAt === null || budget.rateLimitUntil !== deadline(budget.rateLimitedAt, backoff(budget.rateLimitFailures))) {
    throw problem('STATE_INVALID');
  }
  return budget;
}
function requestBudget(state) { return state.requestBudget || emptyRequestBudget(); }
function rebaseRequestBudget(state, at) {
  if (!state.requestBudget) return false;
  const budget = state.requestBudget;
  let changed = false;
  // Rebase a corrected clock once, but retain the remaining gate instead of
  // turning every new form into another allowed request from the old future.
  if (budget.connectAttemptAt !== null && at + CLOCK_SKEW_TOLERANCE_MS < budget.connectAttemptAt) {
    budget.connectAttemptAt = at;
    budget.connectNextAt = deadline(at, REFRESH_MS);
    changed = true;
  }
  if (budget.rateLimitedAt !== null && at + CLOCK_SKEW_TOLERANCE_MS < budget.rateLimitedAt) {
    budget.rateLimitedAt = at;
    budget.rateLimitUntil = deadline(at, backoff(budget.rateLimitFailures));
    changed = true;
  }
  return changed;
}
function recordRateLimit(state, at) {
  const budget = state.requestBudget = requestBudget(state);
  budget.rateLimitFailures = Math.min(6, budget.rateLimitFailures + 1);
  budget.rateLimitedAt = at;
  budget.rateLimitUntil = deadline(at, backoff(budget.rateLimitFailures));
}
function clearRateLimit(state) {
  if (!state.requestBudget) return;
  state.requestBudget.rateLimitedAt = null;
  state.requestBudget.rateLimitUntil = 0;
  state.requestBudget.rateLimitFailures = 0;
}
function validateSnapshot(snapshot, config) {
  if (!object(snapshot) || snapshot.universeId !== config.universeId || snapshot.rootPlaceId !== config.rootPlaceId ||
      typeof snapshot.name !== 'string' || !snapshot.name.trim() || snapshot.name.length > 200 ||
      !validMetric(snapshot.playing) || !validMetric(snapshot.visits) || !validMetric(snapshot.favorites, true) ||
      !validMetric(snapshot.maxPlayers, true) || !timestamp(snapshot.fetchedAt)) throw problem('STATE_INVALID');
  return snapshot;
}
function validateState(state, context) {
  if (!object(state) || state.schema !== 1 || state.version !== VERSION || !snowflake(state.guildId) || !snowflake(state.channelId) ||
      !snowflake(state.botId) || !Number.isSafeInteger(state.configRevision) || state.configRevision < 0 ||
      (state.lastAttemptAt !== null && !timestamp(state.lastAttemptAt)) || !timestamp(state.nextFetchAt) ||
      !Number.isInteger(state.failures) || state.failures < 0 || state.failures > 6 ||
      (state.lastError !== null && !EXTRA_CODES.includes(state.lastError))) throw problem('STATE_INVALID');
  if (state.guildId !== context.guild.id || state.channelId !== context.layout.channelIds.updates || state.botId !== context.botId) {
    throw problem('GUILD_BINDING_CONFLICT');
  }
  if (state.config !== null) validateConfig(state.config);
  if (state.snapshot !== null) {
    if (!state.config) throw problem('STATE_INVALID');
    validateSnapshot(state.snapshot, state.config);
  }
  if (state.config === null && (state.configRevision !== 0 || state.lastAttemptAt !== null || state.nextFetchAt !== 0 || state.failures !== 0 || state.lastError !== null)) throw problem('STATE_INVALID');
  // Additive migration: an older state has no budget. A present but invalid
  // budget is never replaced with an empty one.
  if (Object.hasOwn(state, 'requestBudget')) validateRequestBudget(state.requestBudget);
  return state;
}
async function bound(client, dir, create = false) {
  const context = await loadLayout(client, dir);
  if (!snowflake(context.layout.channelIds.updates)) throw problem('LAYOUT_PENDING');
  const raw = await readJson(statePath(dir), 16384);
  if (raw !== null) return { ...context, state: validateState(raw, context) };
  if (!create) throw problem('LAYOUT_PENDING');
  // A removed index must not silently discard a previously linked game.
  if (await readJson(panelPath(dir), 32768)) throw problem('STATE_INVALID');
  const state = { schema: 1, version: VERSION, guildId: context.guild.id, channelId: context.layout.channelIds.updates,
    botId: context.botId, configRevision: 0, config: null, snapshot: null, lastAttemptAt: null, nextFetchAt: 0,
    failures: 0, lastError: null };
  await writeJson(statePath(dir), state);
  return { ...context, state };
}
async function initialize(client, dir) { return lock(stateLock(dir), () => bound(client, dir, true)); }
function allowedApi(urlString) {
  let url;
  try { url = new URL(urlString); } catch { throw problem('GAME_LINK_INVALID'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) throw problem('GAME_LINK_INVALID');
  if (url.hostname === 'apis.roblox.com' && /^\/universes\/v1\/places\/[1-9][0-9]{0,15}\/universe$/.test(url.pathname) && !url.search) return url.href;
  if (url.hostname === 'games.roblox.com' && url.pathname === '/v1/games' && /^\?universeIds=[1-9][0-9]{0,15}$/.test(url.search)) return url.href;
  throw problem('GAME_LINK_INVALID');
}
async function fetchJson(urlString, options = {}) {
  const url = allowedApi(urlString);
  const controller = new AbortController();
  // Tests may shorten the bound; no caller can extend the production deadline.
  const requestedTimeout = options.requestTimeoutMs ?? FETCH_TIMEOUT_MS;
  if (!Number.isSafeInteger(requestedTimeout) || requestedTimeout < 1 || requestedTimeout > FETCH_TIMEOUT_MS) throw problem('STATE_INVALID');
  const timeout = setTimeout(() => controller.abort(), requestedTimeout);
  timeout.unref?.();
  try {
    const response = await (options.fetch || fetch)(url, { method: 'GET', redirect: 'error', credentials: 'omit',
      headers: { Accept: 'application/json', 'Accept-Encoding': 'identity' }, signal: controller.signal });
    if (!response || response.redirected || (response.url && response.url !== url)) throw problem('ROBLOX_RESPONSE_INVALID');
    if (response.status === 429) throw problem('ROBLOX_RATE_LIMITED');
    if (response.status === 404 || response.status === 403) throw problem('GAME_NOT_AVAILABLE');
    if (response.status !== 200 || !response.ok) throw problem('ROBLOX_UNAVAILABLE');
    const type = response.headers?.get('content-type');
    if (!type || !/^application\/json(?:\s*;|$)/i.test(type)) throw problem('ROBLOX_RESPONSE_INVALID');
    const length = response.headers?.get('content-length');
    if (length !== null && length !== undefined && (!/^[0-9]+$/.test(length) || Number(length) > MAX_RESPONSE_BYTES)) throw problem('ROBLOX_RESPONSE_TOO_LARGE');
    if (!response.body || typeof response.body[Symbol.asyncIterator] !== 'function') throw problem('ROBLOX_RESPONSE_INVALID');
    const chunks = [];
    let bytes = 0;
    for await (const chunk of response.body) {
      const buffer = Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > MAX_RESPONSE_BYTES) { controller.abort(); throw problem('ROBLOX_RESPONSE_TOO_LARGE'); }
      chunks.push(buffer);
    }
    let value;
    try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw problem('ROBLOX_RESPONSE_INVALID'); }
    if (!object(value)) throw problem('ROBLOX_RESPONSE_INVALID');
    return value;
  } catch (error) {
    if (EXTRA_CODES.includes(error?.code)) throw error;
    if (controller.signal.aborted) throw problem('ROBLOX_TIMEOUT');
    throw problem('ROBLOX_UNAVAILABLE');
  } finally {
    // Cancel an unread body on rejected status/headers as well as on timeout.
    controller.abort();
    clearTimeout(timeout);
  }
}
async function readGame(universeId, options = {}, expectedRoot = null) {
  if (!robloxId(universeId)) throw problem('GAME_DATA_INVALID');
  const response = await fetchJson('https://games.roblox.com/v1/games?universeIds=' + universeId, options);
  if (!Array.isArray(response.data)) throw problem('GAME_DATA_INVALID');
  if (response.data.length === 0) throw problem('GAME_NOT_AVAILABLE');
  if (response.data.length !== 1) throw problem('GAME_DATA_INVALID');
  const game = response.data[0];
  if (!object(game) || robloxId(game.id) !== universeId || !robloxId(game.rootPlaceId) ||
      typeof game.name !== 'string' || !game.name.trim() || game.name.length > 200 ||
      !validMetric(game.playing) || !validMetric(game.visits) ||
      (game.favoritedCount !== undefined && game.favoritedCount !== null && !validMetric(game.favoritedCount)) ||
      (game.maxPlayers !== undefined && game.maxPlayers !== null && !validMetric(game.maxPlayers))) throw problem('GAME_DATA_INVALID');
  if (expectedRoot && robloxId(game.rootPlaceId) !== expectedRoot) throw problem('GAME_BINDING_CHANGED');
  return { universeId, rootPlaceId: robloxId(game.rootPlaceId), name: game.name,
    playing: game.playing, visits: game.visits, favorites: game.favoritedCount ?? null, maxPlayers: game.maxPlayers ?? null,
    fetchedAt: now(options) };
}
async function resolveGame(placeId, options = {}) {
  if (!robloxId(placeId)) throw problem('GAME_LINK_INVALID');
  const resolved = await fetchJson('https://apis.roblox.com/universes/v1/places/' + placeId + '/universe', options);
  const universeId = robloxId(resolved.universeId);
  if (!universeId) throw problem('GAME_NOT_AVAILABLE');
  return readGame(universeId, options);
}
async function refresh(client, dir, options = {}) {
  return lock(refreshLock(dir), async () => {
    const { state } = await bound(client, dir);
    const timestamp = now(options);
    if (!state.config) return state;
    if (rebaseRequestBudget(state, timestamp)) await writeJson(statePath(dir), state);
    if (timestamp < requestBudget(state).rateLimitUntil) return state;
    // A corrected system clock must not suppress polling for the duration of
    // the old clock offset. Rebase the attempt once; a retained future-dated
    // snapshot must not repeatedly bypass the shared failure backoff.
    const clockMovedBack = state.lastAttemptAt !== null && timestamp + CLOCK_SKEW_TOLERANCE_MS < state.lastAttemptAt;
    if (!clockMovedBack && timestamp < state.nextFetchAt) return state;
    state.lastAttemptAt = timestamp;
    state.nextFetchAt = deadline(timestamp, REFRESH_MS);
    await writeJson(statePath(dir), state);
    try {
      const snapshot = await readGame(state.config.universeId, options, state.config.rootPlaceId);
      state.snapshot = snapshot;
      state.lastError = null;
      state.failures = 0;
      state.nextFetchAt = deadline(snapshot.fetchedAt, REFRESH_MS);
      clearRateLimit(state);
    } catch (error) {
      state.lastError = EXTRA_CODES.includes(error?.code) ? error.code : 'ROBLOX_UNAVAILABLE';
      state.failures = Math.min(6, state.failures + 1);
      state.nextFetchAt = deadline(timestamp, backoff(state.failures));
      if (error?.code === 'ROBLOX_RATE_LIMITED') {
        recordRateLimit(state, now(options));
        state.nextFetchAt = Math.max(state.nextFetchAt, state.requestBudget.rateLimitUntil);
      }
    }
    await writeJson(statePath(dir), state);
    return state;
  });
}
async function render(client, dir, state, options = {}) {
  return lock(dir + ':game-stats-render', async () => {
    // Re-read after acquiring render order. A delayed private refresh must not
    // overwrite a newly connected game's public panel with its old snapshot.
    const current = await bound(client, dir);
    const emojiIds = options.emojiIds || await readEmojiIds(dir, current.guild);
    return ensurePublicPanel(client, { ...options, dataDir: dir, feature: 'game-stats-panel', channelKey: 'updates', version: VERSION,
      payload: buildGameStatsPanel({ state: current.state, timestamp: now(options), emojiIds }), expectedIds: PANEL_IDS });
  });
}
async function provisionGameStats(client, options = {}) {
  const dir = dataDirectory(options);
  const result = { status: 'pending', version: VERSION, guildId: null, created: false, updated: false };
  try {
    const initial = await initialize(client, dir);
    result.guildId = initial.guild.id;
    const state = await refresh(client, dir, options);
    Object.assign(result, await render(client, dir, state, options));
    result.connected = !!state.config;
    if (state.lastError) { result.status = 'pending'; result.code = state.lastError; }
  } catch (error) { result.status = 'pending'; result.code = safeCode(error, EXTRA_CODES); }
  await writeJson(path.join(dir, 'game-stats-status.json'), { ...result, updatedAt: new Date(now(options)).toISOString() }).catch(() => {});
  return result;
}
async function panelSource(dir, interaction) {
  const context = await bound(interaction.client, dir);
  const panel = await readJson(panelPath(dir), 32768);
  if (!panel || panel.schema !== 1 || panel.guildId !== context.state.guildId || panel.channelId !== context.state.channelId ||
      panel.messageId !== interaction.message?.id || interaction.guildId !== context.state.guildId ||
      interaction.channelId !== context.state.channelId || !isOwnedMessage(interaction.message, context.botId, PANEL_IDS)) throw problem('FORM_INVALID');
  return context;
}
function admin(interaction, guild) {
  return interaction.user.id === guild.ownerId || interaction.memberPermissions?.has(P.Administrator) === true;
}
function validateForm(form, interaction, formNonce) {
  if (!object(form) || form.schema !== 1 || !nonce(form.nonce) || form.nonce !== formNonce ||
      form.userId !== interaction.user.id || form.guildId !== interaction.guildId || form.channelId !== interaction.channelId ||
      form.sourceMessageId !== interaction.message?.id || !timestamp(form.expiresAt) ||
      (form.usedAt !== null && !timestamp(form.usedAt)) || !Number.isSafeInteger(form.configRevision) || form.configRevision < 0) throw problem('FORM_INVALID');
  return form;
}
async function currentForm(dir, interaction, formNonce, revision, options) {
  const context = await panelSource(dir, interaction);
  const form = validateForm(await readJson(formPath(dir, interaction.user.id), 4096), interaction, formNonce);
  if (form.usedAt !== null) throw problem('FORM_INVALID');
  if (form.expiresAt <= now(options)) throw problem('FORM_EXPIRED');
  if (form.configRevision !== revision || context.state.configRevision !== revision) throw problem('CONFIG_CHANGED');
  return { ...context, form };
}
async function currentPublicSource(dir, interaction, context) {
  const check = source => {
    const { channel, botId, guild } = source;
    if (guild.id !== context.state.guildId || channel.id !== context.state.channelId ||
        channel.id !== interaction.channelId || botId !== context.state.botId) throw problem('FORM_INVALID');
    return source;
  };
  const { channel, botId } = check(await getPublicChannel(interaction.client, dir, 'updates'));
  await fetchOwnedMessage(channel, interaction.message.id, botId, PANEL_IDS);
  // The message read may wait behind Discord rate limits. A channel that was
  // public before that await cannot authorize a later request or config commit.
  check(await getPublicChannel(interaction.client, dir, 'updates'));
}
async function availableConnectBudget(dir, state, at) {
  if (rebaseRequestBudget(state, at)) await writeJson(statePath(dir), state);
  const budget = requestBudget(state);
  if (at < budget.rateLimitUntil) throw problem('ROBLOX_RATE_LIMITED');
  if (at < budget.connectNextAt) throw problem('CONNECT_RATE_LIMITED');
}
async function openConnect(dir, interaction, options) {
  // This queue contains local file work only. Opening a new form must remain
  // possible while another submission waits on Discord or Roblox.
  return lock(formPath(dir, interaction.user.id), async () => {
    const { state, guild } = await panelSource(dir, interaction);
    if (!admin(interaction, guild)) throw problem('ACTION_FORBIDDEN');
    const form = { schema: 1, nonce: crypto.randomBytes(12).toString('hex'), userId: interaction.user.id,
      guildId: state.guildId, channelId: state.channelId, sourceMessageId: interaction.message.id,
      expiresAt: deadline(now(options), FORM_TTL), usedAt: null, configRevision: state.configRevision };
    await writeJson(formPath(dir, interaction.user.id), form);
    return buildConnectGameModal(form.nonce, !!state.config);
  });
}
async function connect(dir, interaction, formNonce, options) {
  const placeId = parseGameInput(interaction.fields.getTextInputValue('game'));
  const state = await lock(refreshLock(dir), async () => {
    const context = await panelSource(dir, interaction);
    if (!admin(interaction, context.guild)) throw problem('ACTION_FORBIDDEN');
    const revision = context.state.configRevision;
    await lock(formPath(dir, interaction.user.id), () => currentForm(dir, interaction, formNonce, revision, options));
    await availableConnectBudget(dir, context.state, now(options));
    await assertCurrentAdministrator(context.guild, interaction.user.id);
    await currentPublicSource(dir, interaction, context);
    // Reserve the one server-wide connection attempt before the first Roblox
    // request. New forms, other actors and process restarts share this budget.
    await lock(formPath(dir, interaction.user.id), async () => {
      const { state: latest } = await currentForm(dir, interaction, formNonce, revision, options);
      const at = now(options);
      await availableConnectBudget(dir, latest, at);
      latest.requestBudget = requestBudget(latest);
      latest.requestBudget.connectAttemptAt = at;
      latest.requestBudget.connectNextAt = deadline(at, REFRESH_MS);
      await writeJson(statePath(dir), latest);
    });
    let snapshot;
    try { snapshot = await resolveGame(placeId, options); }
    catch (error) {
      if (error?.code === 'ROBLOX_RATE_LIMITED') {
        const { state: latest } = await bound(interaction.client, dir);
        recordRateLimit(latest, now(options));
        await writeJson(statePath(dir), latest);
      }
      throw error;
    }
    // Permission snapshots from the click are not current authority. Repeat
    // the scoped reads after Roblox, then check the source after that await.
    await assertCurrentAdministrator(context.guild, interaction.user.id);
    await currentPublicSource(dir, interaction, context);
    return lock(formPath(dir, interaction.user.id), async () => {
      const { state: latest, form } = await currentForm(dir, interaction, formNonce, revision, options);
      const committedAt = now(options);
      latest.config = { placeId, universeId: snapshot.universeId, rootPlaceId: snapshot.rootPlaceId,
        connectedBy: interaction.user.id, connectedAt: committedAt };
      latest.configRevision++;
      latest.snapshot = snapshot;
      latest.lastAttemptAt = snapshot.fetchedAt;
      latest.nextFetchAt = deadline(snapshot.fetchedAt, REFRESH_MS);
      latest.failures = 0;
      latest.lastError = null;
      clearRateLimit(latest);
      validateState(latest, context);
      await writeJson(statePath(dir), latest);
      // The new revision already makes this form unusable. A lost secondary
      // write must not report a successful durable connection as a failure.
      form.usedAt = committedAt;
      await writeJson(formPath(dir, interaction.user.id), form).catch(() => {});
      return latest;
    });
  });
  // The committed game binding survives a failed Discord edit and is rendered
  // by the next provisioning tick. Do not make a successful connection retry.
  let note = 'Game connected. This panel will refresh automatically.';
  try { await render(interaction.client, dir, state, options); }
  catch { note = 'Game connected. The public panel is still refreshing and will update automatically.'; }
  // The configuration is already durable. A lost final PATCH response may
  // still have shown this success; do not overwrite it with a false failure.
  await reply(interaction, buildGameStatsReply({ state, timestamp: now(options), emojiIds: options.emojiIds, note })).catch(() => {});
}
async function reply(interaction, payload) {
  if (interaction.deferred) { payload.flags = MessageFlags.IsComponentsV2; await interaction.editReply(payload); }
  else await interaction.reply(payload);
}
async function getConfiguredGame(client, options = {}) {
  try {
    const { state } = await bound(client, dataDirectory(options));
    if (!state.config) return null;
    return { ...state.config, url: 'https://www.roblox.com/games/' + state.config.rootPlaceId };
  } catch { return null; }
}
async function handleGameStatsInteraction(interaction, options = {}) {
  const customId = interaction?.customId;
  const form = typeof customId === 'string' && customId.startsWith(IDS.form) && nonce(customId.slice(IDS.form.length));
  if (!(interaction?.isButton?.() && PANEL_IDS.includes(customId)) && !(interaction?.isModalSubmit?.() && form)) return false;
  if (![interaction.id, interaction.user?.id, interaction.guildId, interaction.channelId, interaction.client?.user?.id].every(snowflake) ||
      interaction.user.bot || interaction.deferred || interaction.replied ||
      !isOwnedMessage(interaction.message, interaction.client.user.id, PANEL_IDS)) return false;
  let acknowledgementStarted = false;
  let acknowledgementConfirmed = false;
  try {
    const dir = dataDirectory(options);
    if (customId === IDS.connect) {
      const modal = await openConnect(dir, interaction, options);
      acknowledgementStarted = true;
      await interaction.showModal(modal);
      acknowledgementConfirmed = true;
      return true;
    }
    acknowledgementStarted = true;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    acknowledgementConfirmed = true;
    const source = await panelSource(dir, interaction);
    options = { ...options, emojiIds: options.emojiIds || await readEmojiIds(dir, source.guild) };
    if (form) await connect(dir, interaction, customId.slice(IDS.form.length), options);
    else if (customId === IDS.about) await reply(interaction, buildStatsAbout({ emojiIds: options.emojiIds }));
    else if (customId === IDS.visit) {
      const game = await getConfiguredGame(interaction.client, options);
      await reply(interaction, game ? buildGameLink(game.url) : buildStatsNotice('Game will be available soon.'));
    } else {
      const state = await refresh(interaction.client, dir, options);
      await reply(interaction, buildGameStatsReply({ state, timestamp: now(options), emojiIds: options.emojiIds,
        note: 'Refresh checks share a 2-minute cooldown. Updated figures also appear on the public panel.' }));
      await render(interaction.client, dir, state, options).catch(() => {});
    }
  } catch (error) {
    // Discord may have accepted the initial response even when its HTTP result
    // was lost. Do not send a second initial response or start mutations then.
    if (acknowledgementStarted && !acknowledgementConfirmed) return true;
    const code = safeCode(error, EXTRA_CODES);
    const message = ['ACTION_FORBIDDEN', 'ADMIN_REQUIRED'].includes(code) ? 'Only current server administrators can connect or replace the game.'
      : code === 'ADMIN_STATE_UNCERTAIN' ? 'Your current administrator access could not be verified. Existing game settings and last known values have been preserved. Please try again shortly.'
      : code === 'CONNECT_RATE_LIMITED' ? 'Connection checks are limited to one attempt every 2 minutes for this server. Existing game settings and last known values have been preserved. Please wait before submitting again.'
      : code === 'ROBLOX_RATE_LIMITED' ? 'Roblox has limited requests. Connection checks and statistics refreshes are waiting together before trying again. Existing game settings and last known values have been preserved.'
      : code === 'GAME_LINK_INVALID' ? 'Enter a public https://www.roblox.com/games/… link or a numeric Place ID. Private-server links, tracking parameters and other sites are not accepted.'
      : ['FORM_INVALID', 'FORM_EXPIRED', 'CONFIG_CHANGED'].includes(code) ? 'This connection form expired, was already used, or a newer game connection replaced it. Open Connect Game again.'
      : 'The game connection or statistics could not be checked right now. Existing settings and last known values have been preserved. Please try again shortly.';
    if (!interaction.replied) await reply(interaction, buildStatsNotice(message)).catch(() => {});
  }
  return true;
}

module.exports = { provisionGameStats, handleGameStatsInteraction, getConfiguredGame, parseGameInput, resolveGame,
  readGame, fetchJson, REFRESH_MS };

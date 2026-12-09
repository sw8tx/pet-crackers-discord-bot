'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { ChannelType, MessageFlags, PermissionFlagsBits: P } = require('discord.js');

const { validateLayoutState } = require('./layout-state.cjs');

const queues = new Map();
const SAFE_CODES = new Set([
  'STATE_INVALID', 'STATE_WRITE_FAILED', 'LAYOUT_PENDING', 'GUILD_BINDING_CONFLICT',
  'SAVED_GUILD_UNAVAILABLE', 'SAVED_CHANNEL_UNAVAILABLE', 'CHANNEL_TYPE_CONFLICT',
  'PRIVATE_CHANNEL_CONFLICT', 'MISSING_PERMISSIONS', 'MESSAGE_UNAVAILABLE',
  'MESSAGE_CONFLICT', 'MESSAGE_CREATE_UNCERTAIN', 'AMBIGUOUS_EXISTING_MESSAGE',
  'HISTORY_UNCERTAIN', 'DISCORD_PERMISSION_DENIED', 'COMMUNITY_RETRY_PENDING',
]);

function problem(code) { return Object.assign(new Error(code), { code }); }
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function snowflake(value) { return typeof value === 'string' && /^[0-9]{16,22}$/.test(value); }
function nonce(value) { return typeof value === 'string' && /^[a-f0-9]{24}$/.test(value); }
function now(options = {}) {
  const value = (options.now || Date.now)();
  if (!Number.isSafeInteger(value) || value < 0 || value > 8640000000000000) throw problem('STATE_INVALID');
  return value;
}
function dataDirectory(options = {}) {
  return path.resolve(options.dataDir || process.env.PET_CRACKERS_DATA_DIR ||
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'PetCrackersBot'));
}
function safeCode(error, extraCodes = []) {
  if (SAFE_CODES.has(error?.code) || new Set(extraCodes).has(error?.code)) return error.code;
  if (error?.status === 403 || [50001, 50013].includes(Number(error?.code))) return 'DISCORD_PERMISSION_DENIED';
  return 'COMMUNITY_RETRY_PENDING';
}
async function lock(key, action) {
  const previous = queues.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(action);
  queues.set(key, current);
  try { return await current; }
  finally { if (queues.get(key) === current) queues.delete(key); }
}
async function readJson(filename, max = 256 * 1024) {
  try {
    if (!Number.isSafeInteger(max) || max < 1) throw problem('STATE_INVALID');
    const stat = await fs.stat(filename);
    if (!stat.isFile() || stat.size > max) throw problem('STATE_INVALID');
    const source = await fs.readFile(filename, 'utf8');
    if (Buffer.byteLength(source) > max) throw problem('STATE_INVALID');
    const value = JSON.parse(source);
    if (!object(value)) throw problem('STATE_INVALID');
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw problem('STATE_INVALID');
  }
}
async function writeJson(filename, value) {
  const temporary = filename + '.' + crypto.randomBytes(12).toString('hex') + '.tmp';
  try {
    if (!object(value)) throw problem('STATE_INVALID');
    await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
    await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try { await fs.rename(temporary, filename); break; }
      catch (error) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 4) throw error;
        await new Promise(resolve => setTimeout(resolve, 25 * 2 ** attempt));
      }
    }
  } catch { throw problem('STATE_WRITE_FAILED'); }
  finally { await fs.unlink(temporary).catch(() => {}); }
}
async function loadLayout(client, dir) {
  const layout = await readJson(path.join(dir, 'server-layout.json'), 32768);
  if (!layout) throw problem('LAYOUT_PENDING');
  validateLayoutState(layout);
  const guild = client.guilds.cache.get(layout.guildId);
  if (!guild || guild.available === false || guild.id !== layout.guildId) throw problem('SAVED_GUILD_UNAVAILABLE');
  if (!snowflake(client.user?.id)) throw problem('STATE_INVALID');
  return { layout, guild, botId: client.user.id };
}
async function getPublicChannel(client, dir, key, options = {}) {
  const context = await loadLayout(client, dir);
  const { guild, layout } = context;
  if (!snowflake(layout.channelIds[key])) throw problem('LAYOUT_PENDING');
  let channel;
  try { channel = await guild.channels.fetch(layout.channelIds[key], { force: true }); }
  catch (error) { throw Number(error?.code) === 10003 ? problem('SAVED_CHANNEL_UNAVAILABLE') : error; }
  if (!channel || channel.guildId !== guild.id || channel.id !== layout.channelIds[key]) throw problem('SAVED_CHANNEL_UNAVAILABLE');
  if (![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) throw problem('CHANNEL_TYPE_CONFLICT');
  const flags = BigInt(channel.flags?.bitfield || 0);
  if (channel.viewable === false || (flags & (1n << 17n)) || !channel.permissionsFor(guild.roles.everyone)?.has(P.ViewChannel)) {
    throw problem('PRIVATE_CHANNEL_CONFLICT');
  }
  const me = guild.members.me || await guild.members.fetchMe();
  const permissions = me && channel.permissionsFor(me);
  const required = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, ...(options.requiredPermissions || [])];
  if (!required.every(bit => permissions?.has(bit))) throw problem('MISSING_PERMISSIONS');
  return { ...context, channel, me };
}
function componentIds(message) {
  const ids = [];
  function walk(component, depth = 0) {
    if (!component || depth > 8) return;
    const value = typeof component.toJSON === 'function' ? component.toJSON() : component;
    const id = value.custom_id ?? value.customId;
    if (typeof id === 'string') ids.push(id);
    for (const child of value.components || []) walk(child, depth + 1);
    if (value.accessory) walk(value.accessory, depth + 1);
  }
  for (const component of message?.components || []) walk(component);
  return ids;
}
function expectedSet(expectedIds) {
  if (!(Array.isArray(expectedIds) || expectedIds instanceof Set)) throw problem('STATE_INVALID');
  const values = [...expectedIds];
  const result = new Set(values);
  if (!values.length || values.length !== result.size || values.some(id => typeof id !== 'string' || id.length < 1 || id.length > 100)) {
    throw problem('STATE_INVALID');
  }
  return result;
}
function isOwnedMessage(message, botId, expectedIds) {
  const expected = expectedSet(expectedIds);
  if (!message || !snowflake(message.id) || message.author?.id !== botId || message.webhookId || message.webhook_id) return false;
  return hasExpectedComponents(message, expected);
}
function hasExpectedComponents(message, expected) {
  try {
    const ids = componentIds(message);
    return ids.length === expected.size && new Set(ids).size === expected.size && ids.every(id => expected.has(id));
  } catch { return false; }
}
function isOwnedInteractionReply(message, botId, expectedIds) {
  const expected = expectedSet(expectedIds);
  if (!snowflake(botId) || !message || !snowflake(message.id) || message.author?.id !== botId) return false;
  const flags = Number(message.flags?.bitfield ?? message.flags ?? 0);
  if (!Number.isSafeInteger(flags) || !(flags & MessageFlags.Ephemeral)) return false;
  // Discord sends interaction replies through the application's webhook.
  // This exception is private-only and accepts exactly this bot/application;
  // public channel messages retain the stricter no-webhooks ownership rule.
  for (const id of [message.webhookId, message.webhook_id, message.applicationId, message.application_id]) {
    if (id !== undefined && id !== null && id !== botId) return false;
  }
  return hasExpectedComponents(message, expected);
}
async function fetchOwnedMessage(channel, messageId, botId, expectedIds) {
  if (!snowflake(messageId)) throw problem('STATE_INVALID');
  let message;
  try { message = await channel.messages.fetch({ message: messageId, force: true, cache: false }); }
  catch (error) {
    if (Number(error?.code) === 10008 && (error.status === undefined || error.status === 404)) throw problem('MESSAGE_UNAVAILABLE');
    throw error;
  }
  // Only Discord's definitive Unknown Message response proves deletion. An
  // empty/malformed success must not permanently retire a suggestion card.
  if (!message) throw problem('HISTORY_UNCERTAIN');
  if (message.id !== messageId) throw problem('MESSAGE_CONFLICT');
  if (!isOwnedMessage(message, botId, expectedIds)) throw problem('MESSAGE_CONFLICT');
  return message;
}
async function findOwnedMessage(channel, botId, expectedIds) {
  expectedSet(expectedIds);
  const matches = new Map();
  const seen = new Set();
  let before;
  for (let page = 0; page < 10; page++) {
    const options = { limit: 100, cache: false };
    if (before) options.before = before;
    const batch = await channel.messages.fetch(options);
    if (!batch || typeof batch.values !== 'function') throw problem('HISTORY_UNCERTAIN');
    const messages = [...batch.values()];
    if (messages.length > 100 || messages.some(message => !snowflake(message?.id) || seen.has(message.id))) throw problem('HISTORY_UNCERTAIN');
    for (const message of messages) {
      seen.add(message.id);
      if (isOwnedMessage(message, botId, expectedIds)) matches.set(message.id, message);
    }
    if (matches.size > 1) throw problem('AMBIGUOUS_EXISTING_MESSAGE');
    if (messages.length < 100) return matches.values().next().value || null;
    const oldest = messages.reduce((id, message) => BigInt(message.id) < BigInt(id) ? message.id : id, messages[0].id);
    if (before && BigInt(oldest) >= BigInt(before)) throw problem('HISTORY_UNCERTAIN');
    before = oldest;
  }
  throw problem('HISTORY_UNCERTAIN');
}
function validatePanelState(state) {
  if (!object(state) || state.schema !== 1 || !snowflake(state.guildId) || !snowflake(state.channelId) ||
      (state.messageId !== null && !snowflake(state.messageId)) || !nonce(state.nonce) ||
      typeof state.sendAttempted !== 'boolean' ||
      (state.version !== null && (typeof state.version !== 'string' || !/^[a-z0-9-]{1,80}$/.test(state.version))) ||
      (state.renderHash !== null && (typeof state.renderHash !== 'string' || !/^[a-f0-9]{64}$/.test(state.renderHash))) ||
      (!state.messageId && (state.version !== null || state.renderHash !== null))) throw problem('STATE_INVALID');
  return state;
}
async function ensurePublicPanel(client, options) {
  const { feature, channelKey, version, payload, expectedIds, legacyExpectedIds } = options;
  if (typeof feature !== 'string' || !/^[a-z][a-z0-9-]{0,50}$/.test(feature) ||
      typeof version !== 'string' || !/^[a-z0-9-]{1,80}$/.test(version) || !object(payload)) throw problem('STATE_INVALID');
  expectedSet(expectedIds);
  const olderSets = legacyExpectedIds === undefined ? [] :
    Array.isArray(legacyExpectedIds[0]) ? legacyExpectedIds : [legacyExpectedIds];
  for (const oldIds of olderSets) expectedSet(oldIds);
  const dir = dataDirectory(options);
  return lock(dir + ':public-panel:' + feature, async () => {
    const filename = path.join(dir, feature + '.json');
    const { guild, channel, botId } = await getPublicChannel(client, dir, channelKey, options);
    const raw = await readJson(filename, 32768);
    let state = raw === null ? null : validatePanelState(raw);
    if (state && (state.guildId !== guild.id || state.channelId !== channel.id)) throw problem('GUILD_BINDING_CONFLICT');
    const save = async () => {
      state.updatedAt = new Date(now(options)).toISOString();
      await writeJson(filename, state);
    };
    if (!state) {
      state = { schema: 1, guildId: guild.id, channelId: channel.id, messageId: null,
        nonce: crypto.randomBytes(12).toString('hex'), sendAttempted: false, version: null, renderHash: null };
      await save();
    }
    const result = { status: 'complete', version, guildId: guild.id, channelId: channel.id,
      messageId: state.messageId, created: false, updated: false };
    const currentDestination = async () => {
      const current = await getPublicChannel(client, dir, channelKey, options);
      if (current.guild.id !== state.guildId || current.channel.id !== state.channelId || current.botId !== botId) {
        throw problem('GUILD_BINDING_CONFLICT');
      }
      return current.channel;
    };
    // A one-time documented panel layout change may alter the exact custom-ID
    // set. Accept only the explicit previous bot-owned set for the same saved
    // bound message; then edit it in place to the new set. Never adopt arbitrary
    // controls or allow this migration to create duplicate panels.
    let message;
    if (state.messageId) {
      try { message = await fetchOwnedMessage(channel, state.messageId, botId, expectedIds); }
      catch (error) {
        if (error.code !== 'MESSAGE_CONFLICT' || !olderSets.length) throw error;
        let found = null;
        for (const oldIds of olderSets) {
          try { found = await fetchOwnedMessage(channel, state.messageId, botId, oldIds); break; }
          catch (legacyError) { if (legacyError.code !== 'MESSAGE_CONFLICT') throw legacyError; }
        }
        if (!found) throw error;
        message = found;
      }
    } else {
      message = await findOwnedMessage(channel, botId, expectedIds);
      // Do not infer absence from multiple independently incomplete scans.
      for (const oldIds of olderSets) {
        if (message) break;
        message = await findOwnedMessage(channel, botId, oldIds);
      }
    }
    if (message && !state.messageId) {
      state.messageId = message.id;
      await save();
    }
    const renderHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    if (!message) {
      if (state.sendAttempted) throw problem('MESSAGE_CREATE_UNCERTAIN');
      state.sendAttempted = true;
      await save();
      let sendStarted = false;
      try {
        // History and durable marker writes can outlive the original public
        // permission snapshot. Recheck the same bound destination before POST.
        const destination = await currentDestination();
        sendStarted = true;
        message = await destination.send({ ...payload, nonce: state.nonce, enforceNonce: true });
      }
      catch (error) {
        // A timeout or 5xx can hide a successful POST; only definitive rejection
        // or a definitely unsent request permits another attempt. If clearing
        // the marker fails, its durable uncertainty remains conservative.
        if (!sendStarted || [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(error?.status)) {
          state.sendAttempted = false;
          await save();
        }
        throw error;
      }
      if (!isOwnedMessage(message, botId, expectedIds)) throw problem('MESSAGE_CONFLICT');
      state.messageId = message.id;
      state.version = version;
      state.renderHash = renderHash;
      await save();
      result.created = true;
    } else {
      // Even an unchanged panel is not reported healthy if its channel became
      // private or its saved binding changed during the message read.
      await currentDestination();
      if (state.version !== version || state.renderHash !== renderHash) {
        const updated = await message.edit(payload);
        if (!isOwnedMessage(updated, botId, expectedIds) || updated.id !== state.messageId) throw problem('MESSAGE_CONFLICT');
        state.version = version;
        state.renderHash = renderHash;
        await save();
        result.updated = true;
      }
    }
    result.messageId = state.messageId;
    return result;
  });
}

module.exports = {
  dataDirectory, readJson, writeJson, lock, problem, safeCode, snowflake, nonce, object, now,
  loadLayout, getPublicChannel, componentIds, isOwnedMessage, isOwnedInteractionReply, findOwnedMessage, fetchOwnedMessage, ensurePublicPanel,
};

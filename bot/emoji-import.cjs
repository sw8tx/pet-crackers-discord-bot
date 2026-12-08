'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { PermissionFlagsBits: P } = require('discord.js');
const { lock } = require('./community-core.cjs');
const { LAYOUT, LAYOUT_VERSION, fetchSetupBotMember } = require('./server-layout.cjs');

const PACK_VERSION = 'pet-crackers-icons-1';
const ASSET_ROOT = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/emotes/pet-crackers-icons-1/';
const MAX_EMOJI_BYTES = 256 * 1024;
const SAFE_CODES = new Set([
  'STATE_INVALID', 'STATE_WRITE_FAILED', 'GUILD_SELECTION_REQUIRED', 'SAVED_GUILD_UNAVAILABLE',
  'GUILD_BINDING_CONFLICT', 'MISSING_PERMISSIONS', 'EMOJI_NAME_CONFLICT', 'SAVED_EMOJI_UNAVAILABLE',
  'EMOJI_CAPACITY', 'ASSET_INVALID', 'ASSET_DOWNLOAD_FAILED', 'MANIFEST_INVALID',
  'DISCORD_PERMISSION_DENIED', 'EMOJI_RATE_LIMITED', 'IMPORT_RETRY_PENDING',
  'LAYOUT_PENDING', 'EMOJI_CREATE_UNCERTAIN', 'EMOJI_STATE_UNCERTAIN',
  'ROLE_STATE_UNCERTAIN',
]);

function problem(code) { return Object.assign(new Error(code), { code }); }
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function isSnowflake(value) { return typeof value === 'string' && /^[0-9]{16,22}$/.test(value); }
function defaultDataDir() {
  return process.env.PET_CRACKERS_DATA_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'PetCrackersBot');
}
function validateManifest(manifest) {
  if (!isObject(manifest) || manifest.schema !== 1 || manifest.version !== PACK_VERSION ||
      !Array.isArray(manifest.emojis) || manifest.emojis.length !== 25) throw problem('MANIFEST_INVALID');
  const names = new Set();
  for (const emoji of manifest.emojis) {
    if (!isObject(emoji) || typeof emoji.name !== 'string' || !/^pc_[a-z0-9_]{1,29}$/.test(emoji.name) ||
        names.has(emoji.name) || emoji.file !== emoji.name + '.webp' ||
        typeof emoji.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(emoji.sha256) ||
        !Number.isSafeInteger(emoji.bytes) || emoji.bytes < 12 || emoji.bytes > MAX_EMOJI_BYTES) {
      throw problem('MANIFEST_INVALID');
    }
    names.add(emoji.name);
  }
  return manifest;
}

async function readJson(filename) {
  try {
    const stat = await fs.stat(filename);
    if (!stat.isFile() || stat.size > 32768) throw problem('STATE_INVALID');
    const bytes = await fs.readFile(filename, 'utf8');
    if (Buffer.byteLength(bytes) > 32768) throw problem('STATE_INVALID');
    const value = JSON.parse(bytes);
    // Only ENOENT means unbound. A present JSON null must never reset a saved guild binding.
    if (!isObject(value)) throw problem('STATE_INVALID');
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw problem('STATE_INVALID');
  }
}
function validateState(state, manifest) {
  if (!isObject(state) || state.schema !== 1 || !isSnowflake(state.guildId) ||
      state.version !== manifest.version || !isObject(state.items) ||
      (state.completedVersion !== null && state.completedVersion !== manifest.version)) throw problem('STATE_INVALID');
  const specs = new Map(manifest.emojis.map(spec => [spec.name, spec]));
  const ids = new Set();
  for (const [name, item] of Object.entries(state.items)) {
    if (!specs.has(name) || !isObject(item) || !isSnowflake(item.id) || ids.has(item.id) ||
        item.sha256 !== specs.get(name).sha256) throw problem('STATE_INVALID');
    ids.add(item.id);
  }
  if (state.completedVersion && ids.size !== manifest.emojis.length) throw problem('STATE_INVALID');
  if (state.pendingCreate !== undefined && state.pendingCreate !== null &&
      (!specs.has(state.pendingCreate) || state.items[state.pendingCreate] || state.completedVersion)) throw problem('STATE_INVALID');
}
function validateLayout(layout) {
  if (!layout) throw problem('LAYOUT_PENDING');
  const categories = new Set(LAYOUT.map(category => category.key));
  const channels = new Set(LAYOUT.flatMap(category => category.channels.map(channel => channel.key)));
  if (!isObject(layout) || layout.schema !== 1 || !isSnowflake(layout.guildId) ||
      !isObject(layout.categoryIds) || !isObject(layout.channelIds) ||
      (layout.completedVersion !== null && layout.completedVersion !== LAYOUT_VERSION) ||
      Object.entries(layout.categoryIds).some(([key, id]) => !categories.has(key) || !isSnowflake(id)) ||
      Object.entries(layout.channelIds).some(([key, id]) => !channels.has(key) || !isSnowflake(id))) throw problem('STATE_INVALID');
  const ids = [...Object.values(layout.categoryIds), ...Object.values(layout.channelIds)];
  if (new Set(ids).size !== ids.length || (layout.completedVersion &&
      (Object.keys(layout.categoryIds).length !== categories.size || Object.keys(layout.channelIds).length !== channels.size))) throw problem('STATE_INVALID');
  const pending = layout.pendingCreate;
  if (pending !== undefined && pending !== null) {
    if (!isObject(pending) || layout.completedVersion || !['category', 'channel'].includes(pending.kind) ||
        typeof pending.key !== 'string') throw problem('STATE_INVALID');
    if (pending.kind === 'category') {
      if (!categories.has(pending.key) || pending.parentId !== null || layout.categoryIds[pending.key]) throw problem('STATE_INVALID');
    } else {
      const parentKey = LAYOUT.find(category => category.channels.some(channel => channel.key === pending.key))?.key;
      if (!channels.has(pending.key) || !isSnowflake(pending.parentId) || layout.channelIds[pending.key] ||
          layout.categoryIds[parentKey] !== pending.parentId) throw problem('STATE_INVALID');
    }
  }
  return layout;
}
function validEmoji(emoji, guild) {
  return emoji && isSnowflake(emoji.id) && emoji.guild?.id === guild.id && typeof emoji.name === 'string' &&
    emoji.name.length > 0 && emoji.name.length <= 32 && (typeof emoji.animated === 'boolean' || emoji.animated === null) &&
    (typeof emoji.managed === 'boolean' || emoji.managed === null) &&
    (emoji.author === null || emoji.author === undefined || isSnowflake(emoji.author.id));
}
async function fetchEmojis(guild) {
  const all = await guild.emojis.fetch();
  if (!all || typeof all.entries !== 'function' || typeof all.get !== 'function') throw problem('EMOJI_STATE_UNCERTAIN');
  for (const [id, emoji] of all.entries()) if (id !== emoji?.id || !validEmoji(emoji, guild)) throw problem('EMOJI_STATE_UNCERTAIN');
  return all;
}
function reconcileEmojis(all, state, manifest, botId) {
  const existing = [...all.values()]; const items = {}; const missing = []; const reusedIds = new Set();
  for (const spec of manifest.emojis) {
    const matches = existing.filter(emoji => emoji.name === spec.name);
    if (matches.length > 1 || matches.some(emoji => emoji.author?.id !== botId || emoji.managed || emoji.animated)) throw problem('EMOJI_NAME_CONFLICT');
    let emoji;
    if (state.items[spec.name]) {
      emoji = all.get(state.items[spec.name].id);
      if (!emoji || emoji.author?.id !== botId || emoji.managed || emoji.animated) throw problem('SAVED_EMOJI_UNAVAILABLE');
      if (matches.length && matches[0].id !== emoji.id) throw problem('EMOJI_NAME_CONFLICT');
    } else emoji = matches[0];
    if (emoji) {
      if (reusedIds.has(emoji.id)) throw problem('EMOJI_NAME_CONFLICT');
      reusedIds.add(emoji.id); items[spec.name] = { id: emoji.id, sha256: spec.sha256 };
    } else missing.push(spec);
  }
  if (state.pendingCreate && !items[state.pendingCreate]) throw problem('EMOJI_CREATE_UNCERTAIN');
  return { items, missing, existing };
}
function assertCapacity(guild, snapshot) {
  const capacity = [50, 100, 150, 250][Number(guild.premiumTier)] || 50;
  const occupied = snapshot.existing.filter(emoji => !emoji.animated && !emoji.managed).length;
  if (occupied + snapshot.missing.length > capacity) throw problem('EMOJI_CAPACITY');
}
async function writeJson(filename, value) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const temporary = filename + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  try {
    await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try { await fs.rename(temporary, filename); break; }
      catch (error) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 4) throw error;
        await new Promise(resolve => setTimeout(resolve, 25 * 2 ** attempt));
      }
    }
  } finally { await fs.unlink(temporary).catch(() => {}); }
}

async function downloadEmoji(spec, fetchImpl) {
  const url = ASSET_ROOT + spec.file;
  let response;
  try {
    // The asset host receives no Discord credentials or ambient authentication.
    response = await fetchImpl(url, {
      redirect: 'error', credentials: 'omit', headers: { Accept: 'image/webp' },
      signal: AbortSignal.timeout(20000),
    });
  } catch { throw problem('ASSET_DOWNLOAD_FAILED'); }
  if (!response || response.status !== 200 || response.redirected || (response.url && response.url !== url)) {
    await response?.body?.cancel?.().catch(() => {});
    throw problem('ASSET_DOWNLOAD_FAILED');
  }
  const declared = response.headers?.get('content-length');
  if (declared !== null && declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) !== spec.bytes)) {
    await response.body?.cancel?.().catch(() => {});
    throw problem('ASSET_INVALID');
  }
  // Read incrementally: an untrusted Content-Length cannot permit an unbounded allocation.
  if (typeof response.body?.getReader !== 'function') throw problem('ASSET_DOWNLOAD_FAILED');
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > spec.bytes || length > MAX_EMOJI_BYTES) throw problem('ASSET_INVALID');
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw SAFE_CODES.has(error.code) ? error : problem('ASSET_DOWNLOAD_FAILED');
  } finally { reader.releaseLock(); }
  const bytes = Buffer.concat(chunks, length);
  if (length !== spec.bytes || bytes.toString('ascii', 0, 4) !== 'RIFF' ||
      bytes.toString('ascii', 8, 12) !== 'WEBP' || bytes.readUInt32LE(4) + 8 !== length ||
      crypto.createHash('sha256').update(bytes).digest('hex') !== spec.sha256) throw problem('ASSET_INVALID');
  return bytes;
}

function safeErrorCode(error) {
  if (SAFE_CODES.has(error?.code)) return error.code;
  if (error?.status === 429 || Number(error?.code) === 429) return 'EMOJI_RATE_LIMITED';
  if (Number(error?.code) === 30008) return 'EMOJI_CAPACITY';
  if (error?.status === 403 || [50001, 50013].includes(Number(error?.code))) return 'DISCORD_PERMISSION_DENIED';
  return 'IMPORT_RETRY_PENDING';
}

async function provisionEmojisPass(client, options = {}) {
  const result = { status: 'pending', version: PACK_VERSION, guildId: null, created: 0, reused: 0, imported: 0, total: 25 };
  let statusFilename;
  try {
    const dataDir = path.resolve(options.dataDir || defaultDataDir());
    const filename = path.join(dataDir, 'emoji-import.json');
    statusFilename = path.join(dataDir, 'emoji-import-status.json');
    let manifest;
    try { manifest = validateManifest(require('./emoji-manifest.json')); }
    catch { throw problem('MANIFEST_INVALID'); }
    let [state, layout] = await Promise.all([readJson(filename), readJson(path.join(dataDir, 'server-layout.json'))]);
    if (state !== null) validateState(state, manifest);
    // Fresh imports wait for the layout's durable binding. They must not create
    // independent binding evidence while the layout's first pass is starting.
    validateLayout(layout);
    if (state && state.guildId !== layout.guildId) throw problem('GUILD_BINDING_CONFLICT');
    const guild = client.guilds.cache.get(layout.guildId);
    result.guildId = layout.guildId;
    if (!guild || guild.id !== layout.guildId || guild.available === false) throw problem('SAVED_GUILD_UNAVAILABLE');
    if (!isSnowflake(client.user?.id)) throw problem('STATE_INVALID');
    const save = async () => {
      state.updatedAt = new Date().toISOString();
      try { await writeJson(filename, state); }
      catch { throw problem('STATE_WRITE_FAILED'); }
    };
    if (!state) {
      state = { schema: 1, guildId: guild.id, version: manifest.version, items: {}, completedVersion: null, pendingCreate: null };
      await save();
    }
    if (state.completedVersion === manifest.version) {
      result.status = 'complete'; result.reused = result.imported = manifest.emojis.length; return result;
    }
    const refresh = async () => {
      const me = await fetchSetupBotMember(guild, client.user.id);
      if (!me.permissions.has(P.CreateGuildExpressions)) throw problem('MISSING_PERMISSIONS');
      const all = await fetchEmojis(guild);
      const snapshot = reconcileEmojis(all, state, manifest, client.user.id);
      assertCapacity(guild, snapshot);
      state.items = snapshot.items;
      if (state.pendingCreate) state.pendingCreate = null;
      result.imported = Object.keys(state.items).length;
      result.reused = result.imported - result.created;
      await save();
      return { ...snapshot, all };
    };
    const initial = await refresh();
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const images = new Map();
    // Validate all remaining bytes before the first upload. Remote names and
    // capacity are checked again after these potentially slow downloads.
    for (const spec of initial.missing) images.set(spec.name, await downloadEmoji(spec, fetchImpl));
    const waitMs = options.waitMs ?? 1000;
    if (!Number.isFinite(waitMs) || waitMs < 0 || waitMs > 60000) throw problem('STATE_INVALID');
    for (const [index, spec] of initial.missing.entries()) {
      if (index && waitMs) await new Promise(resolve => setTimeout(resolve, waitMs));
      const current = await refresh();
      if (state.items[spec.name]) continue;
      state.pendingCreate = spec.name; await save();
      let emoji;
      try {
        emoji = await guild.emojis.create({ attachment: 'data:image/webp;base64,' + images.get(spec.name).toString('base64'),
          name: spec.name, reason: 'Requested Pet Crackers icon pack' });
      } catch (error) {
        if ([400, 401, 403, 404, 405, 413, 415, 422, 429].includes(Number(error?.status))) {
          state.pendingCreate = null; await save();
        }
        throw error;
      }
      if (!validEmoji(emoji, guild) || emoji.name !== spec.name || emoji.author?.id !== client.user.id ||
          emoji.managed || emoji.animated || current.all.has(emoji.id) ||
          typeof emoji.roles?.cache?.size !== 'number' || emoji.roles.cache.size !== 0 ||
          (Array.isArray(emoji._roles) && emoji._roles.length)) throw problem('EMOJI_STATE_UNCERTAIN');
      state.items[spec.name] = { id: emoji.id, sha256: spec.sha256 };
      state.pendingCreate = null; result.created++; result.imported++;
      await save();
    }
    state.completedVersion = manifest.version; await save();
    result.status = 'complete';
  } catch (error) { result.code = safeErrorCode(error); }
  finally {
    if (statusFilename) await writeJson(statusFilename, { ...result, updatedAt: new Date().toISOString() }).catch(() => {});
  }
  return result;
}
async function provisionEmojis(client, options = {}) {
  const dataDir = path.resolve(options.dataDir || defaultDataDir());
  return lock(dataDir + ':emoji-import', () => provisionEmojisPass(client, { ...options, dataDir }));
}

module.exports = { provisionEmojis, validateManifest, ASSET_ROOT, MAX_EMOJI_BYTES };

'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { PermissionFlagsBits: P } = require('discord.js');

const PACK_VERSION = 'pet-crackers-icons-1';
const ASSET_ROOT = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/emotes/pet-crackers-icons-1/';
const MAX_EMOJI_BYTES = 256 * 1024;
const SAFE_CODES = new Set([
  'STATE_INVALID', 'STATE_WRITE_FAILED', 'GUILD_SELECTION_REQUIRED', 'SAVED_GUILD_UNAVAILABLE',
  'GUILD_BINDING_CONFLICT', 'MISSING_PERMISSIONS', 'EMOJI_NAME_CONFLICT', 'SAVED_EMOJI_UNAVAILABLE',
  'EMOJI_CAPACITY', 'ASSET_INVALID', 'ASSET_DOWNLOAD_FAILED', 'MANIFEST_INVALID',
  'DISCORD_PERMISSION_DENIED', 'EMOJI_RATE_LIMITED', 'IMPORT_RETRY_PENDING',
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

async function provisionEmojis(client, options = {}) {
  const result = { status: 'pending', version: PACK_VERSION, guildId: null, created: 0, reused: 0, imported: 0, total: 25 };
  let statusFilename;
  try {
    const dataDir = path.resolve(options.dataDir || defaultDataDir());
    const filename = path.join(dataDir, 'emoji-import.json');
    statusFilename = path.join(dataDir, 'emoji-import-status.json');
    let manifest;
    try { manifest = validateManifest(require('./emoji-manifest.json')); }
    catch { throw problem('MANIFEST_INVALID'); }
    let [state, layout] = await Promise.all([
      readJson(filename), readJson(path.join(dataDir, 'server-layout.json')),
    ]);
    if (state !== null) validateState(state, manifest);
    if (layout !== null && (!isObject(layout) || layout.schema !== 1 || !isSnowflake(layout.guildId))) throw problem('STATE_INVALID');
    if (state && layout && state.guildId !== layout.guildId) throw problem('GUILD_BINDING_CONFLICT');
    const guilds = [...client.guilds.cache.values()];
    const savedGuildId = state?.guildId || layout?.guildId;
    let guild;
    if (savedGuildId) {
      result.guildId = savedGuildId;
      guild = client.guilds.cache.get(savedGuildId);
      if (!guild || guild.available === false) throw problem('SAVED_GUILD_UNAVAILABLE');
    } else {
      if (guilds.length !== 1 || guilds[0].available === false) throw problem('GUILD_SELECTION_REQUIRED');
      guild = guilds[0];
      if (!isSnowflake(guild.id)) throw problem('STATE_INVALID');
      result.guildId = guild.id;
    }
    const save = async () => {
      state.updatedAt = new Date().toISOString();
      try { await writeJson(filename, state); }
      catch { throw problem('STATE_WRITE_FAILED'); }
    };
    if (!state) {
      state = { schema: 1, guildId: guild.id, version: manifest.version, items: {}, completedVersion: null };
      // Bind the installation before its first external mutation, including a partial import.
      await save();
    }
    if (state.completedVersion === manifest.version) {
      // A user may intentionally delete/rename emojis later; a completed pack is never reinstalled.
      result.status = 'complete';
      result.reused = result.imported = manifest.emojis.length;
      return result;
    }
    const me = guild.members.me || await guild.members.fetchMe();
    if (!me?.permissions?.has(P.CreateGuildExpressions)) throw problem('MISSING_PERMISSIONS');
    if (!isSnowflake(client.user?.id)) throw problem('STATE_INVALID');

    // Fetch REST state for every incomplete pass; cached gateway state is not authoritative.
    const all = await guild.emojis.fetch();
    const existing = [...all.values()];
    const missing = [];
    const reusedIds = new Set();
    for (const spec of manifest.emojis) {
      const matches = existing.filter(emoji => emoji.name === spec.name);
      if (matches.length > 1 || matches.some(emoji => emoji.author?.id !== client.user.id || emoji.managed || emoji.animated)) {
        throw problem('EMOJI_NAME_CONFLICT');
      }
      let emoji;
      if (state.items[spec.name]) {
        emoji = all.get(state.items[spec.name].id);
        if (!emoji || emoji.author?.id !== client.user.id || emoji.managed || emoji.animated) throw problem('SAVED_EMOJI_UNAVAILABLE');
        if (matches.length && matches[0].id !== emoji.id) throw problem('EMOJI_NAME_CONFLICT');
      } else {
        // A previous POST can succeed even when its response was lost. Only adopt our own exact name.
        emoji = matches[0];
      }
      if (emoji) {
        if (!isSnowflake(emoji.id)) throw problem('STATE_INVALID');
        // A renamed saved emoji must not also be adopted as a different entry in this pack.
        if (reusedIds.has(emoji.id)) throw problem('EMOJI_NAME_CONFLICT');
        reusedIds.add(emoji.id);
        state.items[spec.name] = { id: emoji.id, sha256: spec.sha256 };
        result.reused++;
        result.imported++;
      } else { missing.push(spec); }
    }
    // Static and animated slots are independent. Extra special-guild capacity is not assumed.
    const capacity = [50, 100, 150, 250][Number(guild.premiumTier)] || 50;
    const occupied = existing.filter(emoji => !emoji.animated && !emoji.managed).length;
    if (occupied + missing.length > capacity) throw problem('EMOJI_CAPACITY');
    await save();

    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const images = new Map();
    // Validate the entire remaining pack before creating anything; no partially downloaded pack is posted.
    for (const spec of missing) images.set(spec.name, await downloadEmoji(spec, fetchImpl));
    const waitMs = options.waitMs ?? 1000;
    if (!Number.isFinite(waitMs) || waitMs < 0 || waitMs > 60000) throw problem('STATE_INVALID');
    for (const [index, spec] of missing.entries()) {
      if (index && waitMs) await new Promise(resolve => setTimeout(resolve, waitMs));
      // discord.js labels raw Buffers image/jpg; an explicit data URI preserves the actual WebP MIME type.
      const emoji = await guild.emojis.create({
        attachment: 'data:image/webp;base64,' + images.get(spec.name).toString('base64'),
        name: spec.name, reason: 'Requested Pet Crackers icon pack',
      });
      if (!isSnowflake(emoji?.id)) throw problem('IMPORT_RETRY_PENDING');
      state.items[spec.name] = { id: emoji.id, sha256: spec.sha256 };
      result.created++;
      result.imported++;
      // Persist after each successful POST; a later retry resumes from the remaining icons.
      await save();
    }
    state.completedVersion = manifest.version;
    await save();
    result.status = 'complete';
  } catch (error) {
    result.code = safeErrorCode(error);
  } finally {
    if (statusFilename) await writeJson(statusFilename, { ...result, updatedAt: new Date().toISOString() }).catch(() => {});
  }
  return result;
}

module.exports = { provisionEmojis, validateManifest, ASSET_ROOT, MAX_EMOJI_BYTES };

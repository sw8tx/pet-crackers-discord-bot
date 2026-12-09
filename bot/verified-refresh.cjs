'use strict';
// Replaces only the bot-owned pc_verified image. Never deletes unrelated emoji.
const path = require('node:path');
const crypto = require('node:crypto');
const { PermissionFlagsBits: P } = require('discord.js');
const { readJson, writeJson, lock, loadLayout, problem, safeCode, snowflake, object, dataDirectory } = require('./community-core.cjs');
const { fetchSetupBotMember } = require('./server-layout.cjs');
const oldManifest = require('./emoji-expansion-manifest.json');

const VERSION = 'pet-crackers-verified-refresh-1';
const ASSET_URL = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/emotes/pet-crackers-verified-1/pc_verified.webp';
const SHA256 = '52f1337e4fbbf0cafe636bf4057b7a7a51987873fe57cb4d9f382f6e99d1e61b';
const BYTES = 2762;
const OLD_NAME = 'pc_verified';
const TEMP_NAME = 'pc_verified_new';
const CODES = ['EMOJI_PACK_PENDING', 'EMOJI_NAME_CONFLICT', 'SAVED_EMOJI_UNAVAILABLE',
  'EMOJI_CAPACITY', 'EMOJI_CREATE_UNCERTAIN', 'EMOJI_STATE_UNCERTAIN',
  'EMOJI_DELETE_UNCERTAIN', 'MISSING_PERMISSIONS', 'ASSET_INVALID',
  'ASSET_DOWNLOAD_FAILED', 'STATE_INVALID', 'STATE_WRITE_FAILED'];
const STAGES = new Set(['start', 'creating', 'created', 'deleting', 'renaming', 'complete']);

function validState(state, guildId, oldId) {
  if (!object(state) || state.schema !== 1 || state.version !== VERSION ||
      state.guildId !== guildId || state.oldId !== oldId ||
      !STAGES.has(state.stage) || (state.newId !== null && !snowflake(state.newId)) ||
      (state.stage === 'start' && state.newId !== null) ||
      (['created', 'deleting', 'renaming', 'complete'].includes(state.stage) && !state.newId)) throw problem('STATE_INVALID');
  return state;
}
function owned(emoji, guildId, botId) {
  return emoji && snowflake(emoji.id) && emoji.guild?.id === guildId &&
    emoji.author?.id === botId && emoji.managed !== true && emoji.animated !== true &&
    (!Array.isArray(emoji._roles) || emoji._roles.length === 0) &&
    (!emoji.roles?.cache || emoji.roles.cache.size === 0);
}
async function fresh(guild) {
  const snapshot = await guild.emojis.fetch();
  if (!snapshot || typeof snapshot.values !== 'function' || typeof snapshot.get !== 'function') throw problem('EMOJI_STATE_UNCERTAIN');
  return snapshot;
}
function singleNamed(snapshot, name) {
  const matches = [...snapshot.values()].filter(e => e?.name === name);
  if (matches.length > 1) throw problem('EMOJI_NAME_CONFLICT');
  return matches[0] || null;
}
async function imageBytes(fetchImpl) {
  let response;
  try {
    response = await fetchImpl(ASSET_URL, { redirect: 'error', credentials: 'omit',
      headers: { Accept: 'image/webp' }, signal: AbortSignal.timeout(20000) });
  } catch { throw problem('ASSET_DOWNLOAD_FAILED'); }
  if (!response || response.status !== 200 || response.redirected ||
      (response.url && response.url !== ASSET_URL)) throw problem('ASSET_DOWNLOAD_FAILED');
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > BYTES) throw problem('ASSET_INVALID');
      chunks.push(Buffer.from(chunk));
    }
  } catch (error) {
    if (error.code === 'ASSET_INVALID') throw error;
    throw problem('ASSET_DOWNLOAD_FAILED');
  }
  const bytes = Buffer.concat(chunks);
  if (size !== BYTES || bytes.toString('ascii', 0, 4) !== 'RIFF' ||
      bytes.toString('ascii', 8, 12) !== 'WEBP' || bytes.readUInt32LE(4) + 8 !== BYTES ||
      crypto.createHash('sha256').update(bytes).digest('hex') !== SHA256) throw problem('ASSET_INVALID');
  return bytes;
}
async function refreshPass(client, options = {}) {
  const dir = dataDirectory(options);
  const filename = path.join(dir, 'emoji-verified-refresh.json');
  const statusFilename = path.join(dir, 'emoji-verified-refresh-status.json');
  const result = { status: 'pending', version: VERSION, replaced: false };
  try {
    const { guild, layout, botId } = await loadLayout(client, dir);
    const pack = await readJson(path.join(dir, 'emoji-import-extra.json'), 32768);
    const original = pack?.items?.[OLD_NAME];
    const expected = oldManifest.emojis.find(e => e.name === OLD_NAME);
    if (!pack || pack.schema !== 1 || pack.guildId !== layout.guildId ||
        pack.version !== oldManifest.version || pack.completedVersion !== oldManifest.version ||
        !object(original) || !snowflake(original.id) || original.sha256 !== expected.sha256) {
      throw problem('EMOJI_PACK_PENDING');
    }
    let state = await readJson(filename, 32768);
    if (state) validState(state, layout.guildId, original.id);
    else {
      state = { schema: 1, version: VERSION, guildId: layout.guildId,
        oldId: original.id, newId: null, stage: 'start' };
      await writeJson(filename, state);
    }
    if (state.stage === 'complete') { result.status = 'complete'; return result; }
    const save = async () => writeJson(filename, state);
    const me = await fetchSetupBotMember(guild, botId);
    if (!me.permissions.has(P.ManageGuildExpressions) || !me.permissions.has(P.CreateGuildExpressions)) throw problem('MISSING_PERMISSIONS');

    let emojis = await fresh(guild);
    let old = emojis.get(state.oldId);
    if (old && (!owned(old, guild.id, botId) || old.name !== OLD_NAME)) throw problem('SAVED_EMOJI_UNAVAILABLE');
    let originalNamed = singleNamed(emojis, OLD_NAME);
    if (originalNamed && originalNamed.id !== state.oldId && originalNamed.id !== state.newId) throw problem('EMOJI_NAME_CONFLICT');
    let candidate = singleNamed(emojis, TEMP_NAME);
    if (candidate && !owned(candidate, guild.id, botId)) throw problem('EMOJI_NAME_CONFLICT');
    if (state.newId) {
      const byId = emojis.get(state.newId);
      if (!byId || !owned(byId, guild.id, botId) ||
          ![TEMP_NAME, OLD_NAME].includes(byId.name)) throw problem('SAVED_EMOJI_UNAVAILABLE');
      if (candidate && candidate.id !== state.newId) throw problem('EMOJI_NAME_CONFLICT');
    } else if (candidate && state.stage !== 'creating') throw problem('EMOJI_NAME_CONFLICT');
    if (!state.newId) {
      if (candidate && state.stage === 'creating') {
        state.newId = candidate.id;
        state.stage = 'created';
        await save();
      } else if (state.stage === 'creating') {
        // A successful POST may have lost its response. Never blindly retry.
        throw problem('EMOJI_CREATE_UNCERTAIN');
      } else {
        const capacity = [50, 100, 150, 250][Number(guild.premiumTier)] || 50;
        const occupied = [...emojis.values()].filter(e => !e.animated && !e.managed).length;
        if (occupied >= capacity) throw problem('EMOJI_CAPACITY');
        const bytes = await imageBytes(options.fetchImpl || globalThis.fetch);
        // Reconfirm the exact target and the temporary name after downloading.
        emojis = await fresh(guild);
        old = emojis.get(state.oldId);
        if (old && (!owned(old, guild.id, botId) || old.name !== OLD_NAME)) throw problem('SAVED_EMOJI_UNAVAILABLE');
        if (singleNamed(emojis, TEMP_NAME) || (singleNamed(emojis, OLD_NAME)?.id !== state.oldId && singleNamed(emojis, OLD_NAME))) throw problem('EMOJI_NAME_CONFLICT');
        state.stage = 'creating';
        await save();
        let created;
        try {
          created = await guild.emojis.create({ name: TEMP_NAME,
            attachment: 'data:image/webp;base64,' + bytes.toString('base64'),
            reason: 'Pet Crackers: replace old Verified emoji artwork' });
        } catch (error) {
          if ([400, 401, 403, 404, 405, 413, 415, 422, 429].includes(Number(error.status))) {
            state.stage = 'start';
            await save();
          }
          throw error;
        }
        if (!owned(created, guild.id, botId) || created.name !== TEMP_NAME || created.id === state.oldId) throw problem('EMOJI_CREATE_UNCERTAIN');
        state.newId = created.id;
        state.stage = 'created';
        await save();
      }
    }

    emojis = await fresh(guild);
    const replacement = emojis.get(state.newId);
    if (!owned(replacement, guild.id, botId) || ![TEMP_NAME, OLD_NAME].includes(replacement.name)) throw problem('SAVED_EMOJI_UNAVAILABLE');
    old = emojis.get(state.oldId);
    if (old) {
      if (!owned(old, guild.id, botId) || old.name !== OLD_NAME) throw problem('SAVED_EMOJI_UNAVAILABLE');
      state.stage = 'deleting';
      await save();
      await guild.emojis.delete(state.oldId, 'Pet Crackers: retire outdated Verified artwork');
    }
    emojis = await fresh(guild);
    if (emojis.has(state.oldId)) throw problem('EMOJI_DELETE_UNCERTAIN');
    if (singleNamed(emojis, OLD_NAME) && singleNamed(emojis, OLD_NAME).id !== state.newId) throw problem('EMOJI_NAME_CONFLICT');
    const current = emojis.get(state.newId);
    if (!owned(current, guild.id, botId) || ![TEMP_NAME, OLD_NAME].includes(current.name)) throw problem('SAVED_EMOJI_UNAVAILABLE');
    if (current.name !== OLD_NAME) {
      state.stage = 'renaming';
      await save();
      await guild.emojis.edit(state.newId, { name: OLD_NAME, reason: 'Pet Crackers: activate refreshed Verified emoji' });
    }
    emojis = await fresh(guild);
    const finalEmoji = emojis.get(state.newId);
    if (!owned(finalEmoji, guild.id, botId) || finalEmoji.name !== OLD_NAME ||
        emojis.has(state.oldId)) throw problem('EMOJI_STATE_UNCERTAIN');
    state.stage = 'complete';
    await save();
    result.status = 'complete';
    result.replaced = true;
  } catch (error) { result.code = safeCode(error, CODES); }
  finally { await writeJson(statusFilename, { ...result, updatedAt: new Date().toISOString() }).catch(() => {}); }
  return result;
}
async function refreshVerifiedEmoji(client, options = {}) {
  const dir = dataDirectory(options);
  return lock(dir + ':verified-refresh', () => refreshPass(client, { ...options, dataDir: dir }));
}
module.exports = { refreshVerifiedEmoji, VERSION, SHA256, BYTES, ASSET_URL };

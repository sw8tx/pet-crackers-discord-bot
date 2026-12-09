'use strict';

// Explicitly requested one-time restoration of the real #support UI.
// Independent of the former applications panel's state: that panel may have
// been manually deleted. Never guess a guild/channel or blast every server.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { dataDirectory, getPublicChannel, readJson, writeJson, lock,
  snowflake, isOwnedMessage, findOwnedMessage, problem } = require('./community-core.cjs');
const { readEmojiIds } = require('./community-theme.cjs');
const { SUPPORT_VERSION, SUPPORT_IDS, buildSupportPanel } = require('./support-content.cjs');

const REVISION = 'pet-crackers-support-restoration-2026-12-09-1';
const IDS = [SUPPORT_IDS.select, SUPPORT_IDS.ingame, SUPPORT_IDS.team,
  SUPPORT_IDS.ai, SUPPORT_IDS.mine, SUPPORT_IDS.help];
const receiptPath = dir => path.join(dir, 'support-restoration-2026-12-09.json');
const statusPath = dir => path.join(dir, 'support-restoration-status.json');
const rootPath = dir => path.join(dir, 'support-desk.json');
const collision = error => Number(error?.code) === 10008 && (error.status === undefined || error.status === 404);
function validReceipt(value, guild, channel, bot) {
  if (!value || value.schema !== 1 || value.revision !== REVISION ||
      value.guildId !== guild || value.channelId !== channel || value.botId !== bot ||
      typeof value.nonce !== 'string' || !/^[a-f0-9]{24}$/.test(value.nonce) ||
      typeof value.attempted !== 'boolean' || typeof value.done !== 'boolean' ||
      (value.messageId !== null && !snowflake(value.messageId)) ||
      (value.renderHash !== undefined && value.renderHash !== null && !/^[a-f0-9]{64}$/.test(value.renderHash)) ||
      (value.done && !value.messageId)) throw problem('STATE_INVALID');
  return value;
}
async function findNonce(channel, target, botId) {
  let before;
  const seen = new Set();
  for (let page = 0; page < 10; page++) {
    const batch = await channel.messages.fetch({ limit: 100, cache: false, ...(before ? { before } : {}) });
    if (!batch || typeof batch.values !== 'function') throw problem('HISTORY_UNCERTAIN');
    const messages = [...batch.values()];
    if (messages.length > 100 || messages.some(msg => !snowflake(msg?.id) || seen.has(msg.id)))
      throw problem('HISTORY_UNCERTAIN');
    let match = null;
    for (const msg of messages) {
      seen.add(msg.id);
      if (msg.nonce !== target) continue;
      if (!isOwnedMessage(msg, botId, IDS) || match) throw problem('MESSAGE_CONFLICT');
      match = msg;
    }
    if (match) return match;
    if (messages.length < 100) return null;
    const oldest = messages.reduce((id, msg) => BigInt(msg.id) < BigInt(id) ? msg.id : id, messages[0].id);
    if (before && BigInt(oldest) >= BigInt(before)) throw problem('HISTORY_UNCERTAIN');
    before = oldest;
  }
  throw problem('HISTORY_UNCERTAIN');
}
async function bindSupportIndex(dir, guildId, channelId, messageId) {
  await lock(dir + ':support-state', async () => {
    const filename = rootPath(dir);
    let current = await readJson(filename, 4 * 1024 * 1024);
    if (!current) {
      // Only a genuinely empty/uninitialized support index can be created.
      // No existing tickets or submissions may silently disappear.
      try {
        const entries = await fs.readdir(path.join(dir, 'support-desk', 'tickets'));
        if (entries.length) throw problem('STATE_INVALID');
      } catch (error) {
        if (error.code !== 'ENOENT') throw problem('STATE_INVALID');
      }
      current = { schema: 1, version: SUPPORT_VERSION, guildId, channelId, messageId,
        categoryId: null, categoryAttempted: false, active: {}, latest: {}, forms: {},
        pendingReopens: {}, scanAfter: null, ticketCount: 0 };
      // Bind the same verified message as the canonical public Support Desk
      // before normal provisioning retries; never create another panel.
      const panelFile = path.join(dir, 'support-desk-panel.json');
      const oldPanel = await readJson(panelFile, 32768);
      if (oldPanel && (oldPanel.schema !== 1 || oldPanel.guildId !== guildId || oldPanel.channelId !== channelId ||
          (oldPanel.messageId !== null && !snowflake(oldPanel.messageId)))) throw problem('GUILD_BINDING_CONFLICT');
      if (!oldPanel || oldPanel.messageId !== messageId) {
        await writeJson(panelFile, { schema: 1, guildId, channelId, messageId,
          nonce: crypto.randomBytes(12).toString('hex'), sendAttempted: true,
          version: null, renderHash: null });
      }
    } else {
      if (current.schema !== 1 || current.version !== SUPPORT_VERSION ||
          current.guildId !== guildId || current.channelId !== channelId ||
          !snowflake(current.messageId) || !current.forms || !current.active) throw problem('GUILD_BINDING_CONFLICT');
      if (current.rescueMessageId && current.rescueMessageId !== messageId) {
        // Preserve any in-flight modal from the previous source revision.
        current.rescuePreviousMessageId = current.rescueMessageId;
      }
      current.rescueMessageId = messageId;
    }
    await writeJson(filename, current);
  });
}
async function rescueSupportPanel(client, options = {}) {
  const dir = dataDirectory(options);
  return lock(dir + ':support-panel-restoration', async () => {
    const result = { status: 'pending', revision: REVISION, posted: false, updated: false, messageId: null };
    try {
      const { guild, channel, botId } = await getPublicChannel(client, dir, 'support');
      let receipt = await readJson(receiptPath(dir), 32768);
      if (receipt) validReceipt(receipt, guild.id, channel.id, botId);
      else {
        receipt = { schema: 1, revision: REVISION, guildId: guild.id, channelId: channel.id,
          botId, nonce: crypto.randomBytes(12).toString('hex'), attempted: false,
          messageId: null, done: false };
        await writeJson(receiptPath(dir), receipt);
      }
      const save = () => writeJson(receiptPath(dir), receipt);
      let message;
      if (receipt.messageId) {
        try {
          message = await channel.messages.fetch({ message: receipt.messageId, force: true, cache: false });
        } catch (error) {
          if (collision(error)) throw problem('MESSAGE_UNAVAILABLE');
          throw error;
        }
        if (!message || message.id !== receipt.messageId || !isOwnedMessage(message, botId, IDS))
          throw problem('MESSAGE_CONFLICT');
      } else if (receipt.attempted) {
        // Unknown POST outcome must never issue a blind second POST.
        message = await findNonce(channel, receipt.nonce, botId);
        if (!message) throw problem('MESSAGE_CREATE_UNCERTAIN');
        receipt.messageId = message.id;
        await save();
      } else {
        // Reuse a matching saved guild's *existing* full three-menu panel if
        // it was already sent by an earlier release; never create a duplicate.
        message = await findOwnedMessage(channel, botId, IDS);
        if (message) {
          receipt.messageId = message.id;
          receipt.attempted = true;
          await save();
        } else {
          const emojiIds = await readEmojiIds(dir, guild);
          const payload = buildSupportPanel({ emojiIds });
          receipt.attempted = true;
          await save();
          let started = false;
          try {
            const fresh = await getPublicChannel(client, dir, 'support');
            if (fresh.guild.id !== guild.id || fresh.channel.id !== channel.id || fresh.botId !== botId)
              throw problem('GUILD_BINDING_CONFLICT');
            started = true;
            message = await fresh.channel.send({ ...payload, nonce: receipt.nonce, enforceNonce: true });
          } catch (error) {
            if (!started || [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(error.status)) {
              receipt.attempted = false; await save();
            }
            throw error;
          }
          if (!message || !snowflake(message.id) || !isOwnedMessage(message, botId, IDS))
            throw problem('MESSAGE_CREATE_UNCERTAIN');
          receipt.messageId = message.id;
          await save();
          result.posted = true;
        }
      }
      const refresh = await getPublicChannel(client, dir, 'support');
      if (refresh.guild.id !== guild.id || refresh.channel.id !== channel.id || refresh.botId !== botId)
        throw problem('GUILD_BINDING_CONFLICT');
      // Cosmetic updates must reach the exact verified live message, including
      // when the original one-time post was already completed. Do not send a
      // replacement post or modify any ticket/member records.
      const currentEmojiIds = await readEmojiIds(dir, guild);
      const desired = buildSupportPanel({ emojiIds: currentEmojiIds });
      const desiredHash = crypto.createHash('sha256').update(JSON.stringify(desired)).digest('hex');
      if (receipt.renderHash !== desiredHash) {
        const updated = await message.edit(desired);
        if (!updated || updated.id !== receipt.messageId || !isOwnedMessage(updated, botId, IDS))
          throw problem('MESSAGE_CONFLICT');
        receipt.renderHash = desiredHash;
        await save();
        result.updated = true;
      }
      await bindSupportIndex(dir, guild.id, channel.id, receipt.messageId);
      receipt.done = true;
      await save();
      result.messageId = receipt.messageId;
      result.channelId = channel.id;
      result.guildId = guild.id;
      result.status = 'complete';
    } catch (error) {
      const codes = ['LAYOUT_PENDING', 'MESSAGE_CONFLICT', 'MESSAGE_UNAVAILABLE', 'MESSAGE_CREATE_UNCERTAIN',
        'HISTORY_UNCERTAIN', 'STATE_INVALID', 'GUILD_BINDING_CONFLICT', 'STATE_WRITE_FAILED',
        'MISSING_PERMISSIONS', 'SAVED_CHANNEL_UNAVAILABLE', 'PRIVATE_CHANNEL_CONFLICT'];
      result.code = codes.includes(error?.code) ? error.code : 'SUPPORT_POST_RETRY_PENDING';
    }
    await writeJson(statusPath(dir), { ...result, updatedAt: new Date().toISOString() }).catch(() => {});
    return result;
  });
}
module.exports = { rescueSupportPanel, REVISION, IDS };

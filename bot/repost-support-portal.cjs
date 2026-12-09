'use strict';

// Owner-requested, one-time repost of the revised support/team hub.
// Reuses the existing application binding and a durable nonce; never
// deletes tickets, changes review records, or repeatedly posts on retries.
const path = require('node:path');
const crypto = require('node:crypto');
const { MessageFlags, TextDisplayBuilder } = require('discord.js');
const { dataDirectory, getPublicChannel, readJson, writeJson, lock,
  isOwnedMessage, snowflake, problem } = require('./community-core.cjs');
const { readEmojiIds } = require('./community-theme.cjs');
const { buildApplicationPanel, APPLICATION_PANEL_VERSION, APPLICATION_IDS } = require('./application-content.cjs');
const { SUPPORT_IDS } = require('./support-content.cjs');

const REQUEST = 'support-team-three-menus-2026-12-09';
const APP = [APPLICATION_IDS.tester, APPLICATION_IDS.creator, APPLICATION_IDS.mine];
const OLD = [...APP, SUPPORT_IDS.select, SUPPORT_IDS.ingame, SUPPORT_IDS.ai];
const CURRENT = [...OLD, SUPPORT_IDS.team];
const receiptPath = dir => path.join(dir, 'support-team-repost.json');
const panelPath = dir => path.join(dir, 'applications-panel.json');
const rootPath = dir => path.join(dir, 'applications.json');
const known = (msg, botId, ids) => isOwnedMessage(msg, botId, ids);
const acceptableOld = (msg, botId) => [APP, OLD, CURRENT].some(ids => known(msg, botId, ids));
const reject = code => problem(code);

function validReceipt(value, guild, channel, botId) {
  if (!value || value.schema !== 1 || value.request !== REQUEST ||
      value.guildId !== guild || value.channelId !== channel || value.botId !== botId ||
      !snowflake(value.oldId) || !/^[a-f0-9]{24}$/.test(value.nonce) ||
      (value.newId !== null && !snowflake(value.newId)) ||
      typeof value.attempted !== 'boolean' || typeof value.done !== 'boolean' ||
      (value.done && !value.newId) || (value.newId && !value.attempted)) throw reject('STATE_INVALID');
  return value;
}
async function findNonce(channel, target, botId) {
  let before;
  const seen = new Set();
  for (let page = 0; page < 10; page++) {
    const batch = await channel.messages.fetch({ limit: 100, cache: false, ...(before ? { before } : {}) });
    if (!batch || typeof batch.values !== 'function') throw reject('HISTORY_UNCERTAIN');
    const messages = [...batch.values()];
    if (messages.length > 100 || messages.some(m => !snowflake(m?.id) || seen.has(m.id))) throw reject('HISTORY_UNCERTAIN');
    let match = null;
    for (const msg of messages) {
      seen.add(msg.id);
      if (msg.nonce !== target) continue;
      if (!known(msg, botId, CURRENT) || match) throw reject('MESSAGE_CONFLICT');
      match = msg;
    }
    if (match) return match;
    if (messages.length < 100) return null;
    const oldest = messages.reduce((v,m) => BigInt(m.id)<BigInt(v)?m.id:v, messages[0].id);
    if (before && BigInt(oldest)>=BigInt(before)) throw reject('HISTORY_UNCERTAIN');
    before = oldest;
  }
  throw reject('HISTORY_UNCERTAIN');
}
async function repostSupportPortal(client, options = {}) {
  const dir = dataDirectory(options);
  const statusPath = path.join(dir, 'support-team-repost-status.json');
  return lock(dir + ':public-panel:applications-panel', async () => {
    const result = { status: 'pending', request: REQUEST, posted: false };
    try {
      const { guild, channel, botId } = await getPublicChannel(client, dir, 'support');
      const [panel, root] = await Promise.all([
        readJson(panelPath(dir), 32768), readJson(rootPath(dir), 4 * 1024 * 1024),
      ]);
      if (!panel || !root || panel.schema !== 1 || root.schema !== 1 ||
          panel.guildId !== guild.id || root.guildId !== guild.id ||
          panel.channelId !== channel.id || root.channelId !== channel.id ||
          !snowflake(panel.messageId) || !snowflake(root.messageId)) throw reject('LAYOUT_PENDING');
      let receipt = await readJson(receiptPath(dir), 32768);
      if (receipt) validReceipt(receipt, guild.id, channel.id, botId);
      else {
        // The old application post is bound by both immutable IDs and current
        // Discord ownership. Do not block an explicit repost merely because
        // its older panel version did not finish its optional UI upgrade.
        // The exact pre-existing message is verified below before POST.
        if (panel.messageId !== root.messageId) throw reject('GUILD_BINDING_CONFLICT');
        receipt = { schema: 1, request: REQUEST, guildId: guild.id, channelId: channel.id,
          botId, oldId: panel.messageId, newId: null,
          nonce: crypto.randomBytes(12).toString('hex'), attempted: false, done: false };
        await writeJson(receiptPath(dir), receipt);
      }
      const save = () => writeJson(receiptPath(dir), receipt);
      if (receipt.done) {
        if (panel.messageId !== receipt.newId || root.messageId !== receipt.newId) throw reject('GUILD_BINDING_CONFLICT');
        result.status = 'complete'; return result;
      }
      if (![receipt.oldId, receipt.newId].includes(panel.messageId) ||
          ![receipt.oldId, receipt.newId].includes(root.messageId)) throw reject('GUILD_BINDING_CONFLICT');

      const payload = buildApplicationPanel({ emojiIds: await readEmojiIds(dir, guild) });
      let old;
      try { old = await channel.messages.fetch({ message: receipt.oldId, force: true, cache: false }); }
      catch (error) {
        if (Number(error?.code) !== 10008 || !receipt.newId) throw error;
      }
      if (old && (!acceptableOld(old, botId) || old.id !== receipt.oldId)) throw reject('MESSAGE_CONFLICT');
      let fresh;
      if (receipt.newId) {
        fresh = await channel.messages.fetch({ message: receipt.newId, force: true, cache: false });
        if (!fresh || fresh.id !== receipt.newId || !known(fresh, botId, CURRENT)) throw reject('MESSAGE_CONFLICT');
      } else if (receipt.attempted) {
        fresh = await findNonce(channel, receipt.nonce, botId);
        if (!fresh) throw reject('MESSAGE_CREATE_UNCERTAIN');
        receipt.newId = fresh.id;
        await save();
      } else {
        if (!old) throw reject('MESSAGE_UNAVAILABLE');
        receipt.attempted = true;
        await save();
        let sending = false;
        try {
          const check = await getPublicChannel(client, dir, 'support');
          if (check.channel.id !== channel.id || check.botId !== botId) throw reject('GUILD_BINDING_CONFLICT');
          sending = true;
          fresh = await check.channel.send({ ...payload, nonce: receipt.nonce, enforceNonce: true });
        } catch (error) {
          if (!sending || [400,401,403,404,405,413,415,422,429].includes(error?.status)) {
            receipt.attempted = false;
            await save();
          }
          throw error;
        }
        if (!fresh || !snowflake(fresh.id) || !known(fresh, botId, CURRENT) ||
            fresh.id === receipt.oldId) throw reject('MESSAGE_CONFLICT');
        receipt.newId = fresh.id;
        await save();
        result.posted = true;
      }

      // Keep public panel and application index consistent across a retry.
      const currentPanel = await readJson(panelPath(dir), 32768);
      if (!currentPanel || currentPanel.guildId !== guild.id || currentPanel.channelId !== channel.id ||
          ![receipt.oldId, receipt.newId].includes(currentPanel.messageId)) throw reject('GUILD_BINDING_CONFLICT');
      if (currentPanel.messageId !== receipt.newId) {
        currentPanel.messageId = receipt.newId;
        currentPanel.nonce = receipt.nonce;
        currentPanel.sendAttempted = true;
        currentPanel.version = null;
        currentPanel.renderHash = null;
        await writeJson(panelPath(dir), currentPanel);
      }
      await lock(dir + ':applications-state', async () => {
        const current = await readJson(rootPath(dir), 4 * 1024 * 1024);
        if (!current || current.guildId !== guild.id || current.channelId !== channel.id ||
            ![receipt.oldId, receipt.newId].includes(current.messageId)) throw reject('GUILD_BINDING_CONFLICT');
        if (current.messageId !== receipt.newId) {
          current.messageId = receipt.newId;
          await writeJson(rootPath(dir), current);
        }
      });
      // Support accepts this same second public message as a verified ticket
      // source, without changing its original support message ID or records.
      // Keep the new post even if the optional support index is not ready yet;
      // normal provision retries reconcile the saved applications binding.
      try {
        await lock(dir + ':support-state', async () => {
          const supportFile = path.join(dir, 'support-desk.json');
          const support = await readJson(supportFile, 4 * 1024 * 1024);
          if (!support) return;
          if (support.schema !== 1 || support.guildId !== guild.id ||
              support.channelId !== channel.id || !snowflake(support.messageId) ||
              (support.portalMessageId && ![receipt.oldId, receipt.newId].includes(support.portalMessageId))) {
            throw reject('GUILD_BINDING_CONFLICT');
          }
          if (support.portalMessageId !== receipt.newId) {
            support.portalMessageId = receipt.newId;
            await writeJson(supportFile, support);
          }
        });
      } catch {
        // Existing support records are never reset or discarded. Its normal
        // provisioner can reconcile this binding on the next ready retry.
      }
      receipt.done = true;
      await save();
      result.status = 'complete';
      // Leave the old bot-owned post as a link to the new one. Do not delete it:
      // members may have historical interaction references to its message ID.
      if (old && receipt.oldId !== receipt.newId) {
        try {
          const link = 'https://discord.com/channels/' + guild.id + '/' + channel.id + '/' + receipt.newId;
          const updated = await old.edit({ flags: MessageFlags.IsComponentsV2,
            components: [new TextDisplayBuilder().setContent(
              '🐾 This panel was updated. [Open the latest Pet Crackers Support & Team menu](' + link + ').').toJSON()],
            allowedMentions: { parse: [], repliedUser: false } });
          if (updated?.id !== receipt.oldId) throw reject('MESSAGE_CONFLICT');
        } catch { /* The new functional panel is already safely bound. */ }
      }
    } catch (error) {
      result.code = ['LAYOUT_PENDING','GUILD_BINDING_CONFLICT','STATE_INVALID','MESSAGE_CONFLICT',
        'MESSAGE_UNAVAILABLE','MESSAGE_CREATE_UNCERTAIN','HISTORY_UNCERTAIN'].includes(error?.code)
        ? error.code : 'REPOST_RETRY_PENDING';
    }
    await writeJson(statusPath, { ...result, updatedAt: new Date().toISOString() }).catch(() => {});
    return result;
  });
}
module.exports = { repostSupportPortal, REQUEST, CURRENT };

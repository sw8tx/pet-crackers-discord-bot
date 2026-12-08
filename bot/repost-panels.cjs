'use strict';

// Explicit one-time delivery of fresh public Pet Crackers panels.
// This never resets feature records, tickets, roles, XP, game data or user forms.
const path = require('node:path');
const crypto = require('node:crypto');
const { ChannelType, MessageFlags, PermissionFlagsBits: P, TextDisplayBuilder } = require('discord.js');
const { dataDirectory, loadLayout, getPublicChannel, readJson, writeJson, lock,
  snowflake, nonce, isOwnedMessage, componentIds, problem } = require('./community-core.cjs');
const { readEmojiIds, brandedBanner } = require('./community-theme.cjs');
const { buildWelcomePanel } = require('./panel-content.cjs');
const { buildMemberHub } = require('./member-hub-content.cjs');
const { buildApplicationPanel } = require('./application-content.cjs');
const { buildSupportPanel } = require('./support-content.cjs');
const { buildBugReportPanel } = require('./bug-report-content.cjs');
const { buildSuggestionPanel } = require('./suggestion-content.cjs');
const { buildGiveawayPanel } = require('./giveaway-content.cjs');
const { buildGameCodePanel } = require('./game-code-content.cjs');
const { buildGameStatsPanel } = require('./game-stats-content.cjs');
const { buildGuardPanel } = require('./guard-content.cjs');
const { getConfiguredGame } = require('./game-stats.cjs');

const REQUEST = 'repost-2026-12-08-1';
const LIST = Object.freeze([
  { name: 'rules', channel: 'rules', file: 'community-panel.json' },
  { name: 'member-hub', channel: 'welcome', file: 'member-hub-panel.json' },
  { name: 'bug-reports', channel: 'bug-reports', file: 'bug-reports.json', nested: true, mutex: 'panel' },
  { name: 'support', channel: 'support', file: 'support-desk-panel.json', root: 'support-desk.json', rootMutex: 'support-state' },
  { name: 'applications', channel: 'support', file: 'applications-panel.json', root: 'applications.json', rootMutex: 'applications-state' },
  { name: 'suggestions', channel: 'suggestions', file: 'suggestions-panel.json' },
  { name: 'giveaways', channel: 'giveaways', file: 'giveaways-panel.json' },
  { name: 'codes', channel: 'codes', file: 'game-codes-panel.json' },
  { name: 'game-status', channel: 'updates', file: 'game-stats-panel.json' },
  { name: 'server-safety', file: 'server-guard.json', nested: true, guard: true, mutex: 'server-guard' },
  { name: 'announcements', channel: 'announcements', announcement: true },
  // One verified, durable welcome/instructions post per other public text area.
  // Voice and private moderation channels are never banner destinations.
  { name: 'welcome-intro', channel: 'welcome', announcement: true, static: true },
  { name: 'rules-intro', channel: 'rules', announcement: true, static: true },
  { name: 'updates-intro', channel: 'updates', announcement: true, static: true },
  { name: 'general-intro', channel: 'general', announcement: true, static: true },
  { name: 'media-intro', channel: 'media', announcement: true, static: true },
]);
const statusFile = dir => path.join(dir, 'repost-panels.json');
const same = (a, b) => a && a === b;
function validReceipt(value, context) {
  if (!value || value.schema !== 1 || value.request !== REQUEST || value.guildId !== context.guild.id ||
      value.botId !== context.botId || !value.items || Array.isArray(value.items) || typeof value.items !== 'object') {
    throw problem('STATE_INVALID');
  }
  for (const [name, item] of Object.entries(value.items)) {
    if (!LIST.some(row => row.name === name) || !item || !nonce(item.nonce) ||
        (item.oldId !== null && !snowflake(item.oldId)) ||
        (item.newId !== null && !snowflake(item.newId)) ||
        typeof item.attempted !== 'boolean' || typeof item.done !== 'boolean' ||
        (item.done && !item.newId)) throw problem('STATE_INVALID');
  }
  return value;
}
function validatePanelRow(state, row, context, channelId) {
  const panel = row.nested ? state?.panel : state;
  if (!panel || !nonce(panel.nonce) || (panel.messageId !== null && !snowflake(panel.messageId)) ||
      (state.guildId !== context.guild.id && !row.guard) ||
      (!row.guard && state.channelId !== channelId) ||
      (row.guard && (state.guildId !== context.guild.id || state.botId !== context.botId ||
        state.channels?.trap !== channelId)) ||
      typeof (row.guard ? panel.attempted : panel.sendAttempted) !== 'boolean') throw problem('STATE_INVALID');
  return panel;
}
async function destination(client, dir, row, context) {
  if (!row.guard) return (await getPublicChannel(client, dir, row.channel)).channel;
  const state = await readJson(path.join(dir, row.file), 8 * 1024 * 1024);
  const channelId = state?.channels?.trap;
  if (!snowflake(channelId) || state.guildId !== context.guild.id || state.botId !== context.botId) throw problem('STATE_INVALID');
  const channel = await context.guild.channels.fetch(channelId, { force: true });
  const everyone = context.guild.roles.everyone;
  const me = context.guild.members.me || await context.guild.members.fetchMe();
  if (!channel || channel.id !== channelId || channel.guildId !== context.guild.id ||
      channel.type !== ChannelType.GuildText || channel.viewable === false ||
      !channel.permissionsFor(everyone)?.has(P.ViewChannel) ||
      ![P.ViewChannel, P.SendMessages, P.ReadMessageHistory].every(bit => channel.permissionsFor(me)?.has(bit))) {
    throw problem('PRIVATE_CHANNEL_CONFLICT');
  }
  return channel;
}
function simpleBannerMessage(title, banner, details) {
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [
      new TextDisplayBuilder().setContent('## ' + title).toJSON(),
      brandedBanner(banner).toJSON(),
      new TextDisplayBuilder().setContent(details).toJSON(),
    ],
    allowedMentions: { parse: [], repliedUser: false },
  };
}
async function content(row, context, dir, emojiIds) {
  const channels = context.layout.channelIds;
  switch (row.name) {
    case 'rules': {
      const game = await getConfiguredGame(context.guild.client, { dataDir: dir }).catch(() => null);
      return buildWelcomePanel({ channels, emojiIds, gameUrl: game?.url });
    }
    case 'member-hub': return buildMemberHub({ channels, emojiIds });
    case 'bug-reports': return buildBugReportPanel({ channels, emojiIds });
    case 'support': return buildSupportPanel({ emojiIds });
    case 'applications': return buildApplicationPanel({ emojiIds });
    case 'suggestions': return buildSuggestionPanel({ emojiIds });
    case 'giveaways': return buildGiveawayPanel({ emojiIds });
    case 'codes': {
      const data = await readJson(path.join(dir, 'game-codes.json'), 4 * 1024 * 1024);
      if (!data || !data.active || !data.records) throw problem('STATE_INVALID');
      return buildGameCodePanel({ emojiIds, activeCount: Object.keys(data.active).length,
        hasRecords: Object.keys(data.records).length > 0 });
    }
    case 'game-status': {
      const data = await readJson(path.join(dir, 'game-stats.json'), 1024 * 1024);
      return buildGameStatsPanel({ state: data, timestamp: Date.now(), emojiIds });
    }
    case 'server-safety': return buildGuardPanel({ generalId: channels.general, emojiIds });
    case 'welcome-intro': return simpleBannerMessage('Welcome to Pet Crackers', 'welcome',
      'Welcome to our community! Read the server rules, select your roles using the Member Hub, and get ready for the game launch.');
    case 'rules-intro': return simpleBannerMessage('Server Rules', 'rules',
      'Be respectful, keep everyone safe, avoid spam and scams, and follow Discord and Roblox rules. Use the Server Rules button for the full guidance.');
    case 'updates-intro': return simpleBannerMessage('Game Updates', 'updates',
      'Official development updates, previews and patch notes will appear here. The Roblox experience is Coming Soon; no live game statistics are available yet.');
    case 'general-intro': return simpleBannerMessage('General Chat', 'general',
      'Meet the community, be kind to other players and keep conversations appropriate. For private help, use the Support Desk.');
    case 'media-intro': return simpleBannerMessage('Media Gallery', 'media',
      'Share your Pet Crackers screenshots, fan art and clips here. Keep posts safe, original and respectful of other creators.');
    case 'announcements': return {
      flags: MessageFlags.IsComponentsV2,
      components: [
        new TextDisplayBuilder().setContent('## 🐾 Pet Crackers · Coming Soon').toJSON(),
        brandedBanner('announcements').toJSON(),
        new TextDisplayBuilder().setContent(
          'An adventure full of cute pets is on its way. Follow this channel for official launch news, updates and events. ' +
          'The Roblox game is not published yet; a real game link will be shared here when it is ready.').toJSON(),
      ],
      allowedMentions: { parse: [], repliedUser: false },
    };
    default: throw problem('STATE_INVALID');
  }
}
function messageIds(payload) {
  const ids = componentIds(payload);
  if (!ids.length && payload.components?.length && payload.components.every(item => item.type === 10 || item.type === 12)) return [];
  if (!ids.length || new Set(ids).size !== ids.length) throw problem('STATE_INVALID');
  return ids;
}
async function searchNonce(channel, target, botId, ids) {
  let before;
  const seen = new Set();
  for (let page = 0; page < 10; page++) {
    const opts = { limit: 100, cache: false };
    if (before) opts.before = before;
    const batch = await channel.messages.fetch(opts);
    if (!batch || typeof batch.values !== 'function') throw problem('HISTORY_UNCERTAIN');
    const messages = [...batch.values()];
    if (messages.length > 100 || messages.some(m => !snowflake(m?.id) || seen.has(m.id))) throw problem('HISTORY_UNCERTAIN');
    let match = null;
    for (const m of messages) {
      seen.add(m.id);
      if (m.nonce !== target) continue;
      const owned = ids.length ? isOwnedMessage(m, botId, ids) : m.author?.id === botId && !m.webhookId;
      if (!owned || match) throw problem('MESSAGE_CONFLICT');
      match = m;
    }
    if (match) return match;
    if (messages.length < 100) return null;
    const oldest = messages.reduce((v, m) => BigInt(m.id) < BigInt(v) ? m.id : v, messages[0].id);
    if (before && BigInt(oldest) >= BigInt(before)) throw problem('HISTORY_UNCERTAIN');
    before = oldest;
  }
  throw problem('HISTORY_UNCERTAIN');
}
async function original(channel, id, botId, ids) {
  if (!id) return null;
  let m;
  try { m = await channel.messages.fetch({ message: id, force: true, cache: false }); }
  catch (error) {
    if (Number(error?.code) === 10008 && (error.status === undefined || error.status === 404)) return null;
    throw error;
  }
  if (!m || m.id !== id || (ids.length ? !isOwnedMessage(m, botId, ids) : m.author?.id !== botId)) throw problem('MESSAGE_CONFLICT');
  return m;
}
async function commitPanel(dir, row, context, channelId, item) {
  if (row.announcement) return;
  const file = path.join(dir, row.file);
  const rootFile = row.root && path.join(dir, row.root);
  const state = await readJson(file, 8 * 1024 * 1024);
  const panel = validatePanelRow(state, row, context, channelId);
  if (panel.messageId !== item.newId) {
    if (!same(panel.messageId, item.oldId)) throw problem('MESSAGE_CONFLICT');
    panel.messageId = item.newId;
    panel.nonce = item.nonce;
    if (row.guard) {
      panel.attempted = true;
      panel.hash = null;
    } else {
      panel.sendAttempted = true;
      panel.renderHash = null;
      panel.version = null;
    }
    await writeJson(file, state);
  }
  if (rootFile) {
    const run = async () => {
      const root = await readJson(rootFile, 4 * 1024 * 1024);
      if (!root || root.schema !== 1 || root.guildId !== context.guild.id || root.channelId !== channelId ||
          ![item.oldId, item.newId].includes(root.messageId)) throw problem('GUILD_BINDING_CONFLICT');
      if (root.messageId !== item.newId) {
        root.messageId = item.newId;
        await writeJson(rootFile, root);
      }
    };
    await lock(dir + ':' + row.rootMutex, run);
  }
}
async function deliver(client, dir, row, context, receipt, save, emojiIds, assertCanPost) {
  const channel = await destination(client, dir, row, context);
  const file = row.announcement ? null : path.join(dir, row.file);
  let state = null, panel = null;
  if (file) {
    state = await readJson(file, 8 * 1024 * 1024);
    panel = validatePanelRow(state, row, context, channel.id);
    // Keep an unrelated active state or an incomplete initialization intact.
    if (!panel.messageId || !(row.guard ? panel.attempted : panel.sendAttempted)) throw problem('LAYOUT_PENDING');
  }
  const payload = await content(row, { ...context, guild: { ...context.guild, client } }, dir, emojiIds);
  const ids = messageIds(payload);
  const oldId = panel?.messageId || null;
  let item = receipt.items[row.name];
  if (!item) {
    item = receipt.items[row.name] = { nonce: crypto.randomBytes(12).toString('hex'),
      oldId, newId: null, attempted: false, done: false };
    await save();
  }
  if (item.done) return false;
  if (panel && ![item.oldId, item.newId].includes(panel.messageId)) throw problem('MESSAGE_CONFLICT');
  let fresh;
  if (item.newId) {
    fresh = await channel.messages.fetch({ message: item.newId, force: true, cache: false });
    if (!fresh || fresh.id !== item.newId || (ids.length ? !isOwnedMessage(fresh, context.botId, ids) :
      fresh.author?.id !== context.botId)) throw problem('MESSAGE_CONFLICT');
  } else if (item.attempted) {
    fresh = await searchNonce(channel, item.nonce, context.botId, ids);
    if (!fresh) throw problem('MESSAGE_CREATE_UNCERTAIN');
    item.newId = fresh.id;
    await save();
  } else {
    if (item.oldId) await original(channel, item.oldId, context.botId, ids);
    if (assertCanPost) assertCanPost();
    item.attempted = true;
    await save();
    let began = false;
    try {
      const again = await destination(client, dir, row, context);
      if (again.id !== channel.id) throw problem('GUILD_BINDING_CONFLICT');
      if (assertCanPost) assertCanPost();
      began = true;
      fresh = await again.send({ ...payload, nonce: item.nonce, enforceNonce: true });
    } catch (error) {
      if (!began || [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(error?.status)) {
        item.attempted = false;
        await save();
      }
      throw error;
    }
    if (!fresh || !snowflake(fresh.id) || (ids.length ? !isOwnedMessage(fresh, context.botId, ids) :
      fresh.author?.id !== context.botId)) throw problem('MESSAGE_CONFLICT');
    item.newId = fresh.id;
    await save();
  }
  if (!row.announcement) {
    const mutex = row.mutex ? dir + ':' + row.mutex : dir + ':public-panel:' + row.file.replace(/\.json$/, '');
    await lock(mutex, async () => commitPanel(dir, row, context, channel.id, item));
  }
  item.done = true;
  await save();
  // Only after the new source is fully committed, turn an existing exact owned
  // old card into a pointer. A failure cannot undo the new source or resend it.
  if (item.oldId && item.oldId !== item.newId) {
    try {
      const previous = await original(channel, item.oldId, context.botId, ids);
      if (previous) await previous.edit({ flags: MessageFlags.IsComponentsV2,
        components: [new TextDisplayBuilder().setContent(
          '🐾 This panel was updated. [Open the latest Pet Crackers panel](https://discord.com/channels/' +
          context.guild.id + '/' + channel.id + '/' + item.newId + ').').toJSON()],
        allowedMentions: { parse: [], repliedUser: false } });
    } catch { /* The new functional panel is already safely bound. */ }
  }
  return true;
}
// A one-time announcements message has no general feature provisioner.
// Refresh only the exact old bot-owned Coming Soon card created by this module;
// never create another message or alter a staff-edited announcement.
async function refreshAnnouncement(client, dir, context, row, item) {
  if (!row.announcement || !item?.done || !snowflake(item.newId)) throw problem('STATE_INVALID');
  const channel = await destination(client, dir, row, context);
  const message = await channel.messages.fetch({ message: item.newId, force: true, cache: false });
  if (!message || message.id !== item.newId || message.author?.id !== context.botId ||
      message.webhookId || message.webhook_id) throw problem('MESSAGE_CONFLICT');
  const components = (message.components || []).map(component =>
    typeof component?.toJSON === 'function' ? component.toJSON() : component);
  const payload = await content(row, { ...context, guild: { ...context.guild, client } }, dir, {});
  const desired = payload.components;
  if (components.length !== 3 || components[0]?.type !== 10 || components[1]?.type !== 12 ||
      components[2]?.type !== 10 || components[0].content !== desired[0].content ||
      components[2].content !== desired[2].content ||
      components[1]?.items?.length !== 1 || typeof components[1].items[0]?.media?.url !== 'string') {
    throw problem('MESSAGE_CONFLICT');
  }
  const oldUrl = components[1].items[0].media.url;
  const newUrl = desired[1].items[0].media.url;
  if (oldUrl === newUrl) return false;
  const permitted = new Set([
    'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-v3/game-status.webp',
    'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-red-1/game-status.webp',
    'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-red-1/announcements.webp',
  ]);
  if (!permitted.has(oldUrl)) throw problem('MESSAGE_CONFLICT');
  const sameChannel = await destination(client, dir, row, context);
  if (sameChannel.id !== channel.id) throw problem('GUILD_BINDING_CONFLICT');
  const updated = await message.edit(payload);
  if (!updated || updated.id !== item.newId || updated.author?.id !== context.botId) throw problem('MESSAGE_CONFLICT');
  return true;
}
async function repostPanels(client, options = {}) {
  const dir = dataDirectory(options);
  return lock(dir + ':repost-panels', async () => {
    if (options.assertCanPost) options.assertCanPost();
    const context = await loadLayout(client, dir);
    let receipt = await readJson(statusFile(dir), 32768);
    if (receipt) validReceipt(receipt, context);
    else {
      receipt = { schema: 1, request: REQUEST, guildId: context.guild.id,
        botId: context.botId, items: {} };
      await writeJson(statusFile(dir), receipt);
    }
    const save = () => writeJson(statusFile(dir), receipt);
    const emojiIds = await readEmojiIds(dir, context.guild);
    let newlySent = 0;
    let pending = 0;
    for (const row of LIST) {
      if (receipt.items[row.name]?.done) {
        if (row.announcement && !row.static) {
          try { await refreshAnnouncement(client, dir, context, row, receipt.items[row.name]); }
          catch { pending++; }
        }
        continue;
      }
      try {
        if (options.assertCanPost) options.assertCanPost();
        if (await deliver(client, dir, row, context, receipt, save, emojiIds, options.assertCanPost)) newlySent++;
      } catch {
        pending++;
      }
    }
    return { status: pending ? 'pending' : 'complete', total: LIST.length,
      completed: LIST.filter(row => receipt.items[row.name]?.done).length, newlySent, pending };
  });
}
module.exports = { repostPanels, REQUEST };

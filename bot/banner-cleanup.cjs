'use strict';

// Owner-requested, one-time in-place removal of decorative panel artwork.
// Never send or delete messages, reset feature state, or touch member media.
const path = require('node:path');
const { ChannelType, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const { dataDirectory, loadLayout, getPublicChannel, readJson, writeJson, lock,
  snowflake, problem } = require('./community-core.cjs');
const { LAYOUT } = require('./layout-state.cjs');
const KEYS = Object.freeze([...LAYOUT.flatMap(group => group.channels
  .filter(spec => spec.type === ChannelType.GuildText).map(spec => spec.key)), 'trap']);
const bannerUrl = /^https:\/\/raw\.githubusercontent\.com\/sw8tx\/pet-crackers-discord-bot\/(?:main|[a-f0-9]{40})\/assets\/panels\/(?:community-v[123]|community-red-[12]|bug-reports-v1)\/[a-z0-9_-]+\.webp$/;
const plain = value => typeof value?.toJSON === 'function' ? value.toJSON() : value;

function stripPanelBanners(components) {
  let changed = false;
  function walk(input) {
    const component = plain(input);
    if (!component || typeof component !== 'object') throw problem('MESSAGE_CONFLICT');
    if (component.type === 12 && Array.isArray(component.items)) {
      const items = component.items.filter(item => !bannerUrl.test(item?.media?.url || ''));
      if (items.length !== component.items.length) {
        changed = true;
        return items.length ? { ...component, items } : null;
      }
    }
    if (Array.isArray(component.components)) {
      const children = component.components.map(walk).filter(child => child !== null);
      if (children.length !== component.components.length && !children.length && component.type === 17) {
        changed = true;
        return null;
      }
      return { ...component, components: children };
    }
    return component;
  }
  if (!Array.isArray(components)) throw problem('MESSAGE_CONFLICT');
  const next = components.map(walk).filter(component => component !== null);
  return { changed, components: next };
}
function ownV2(message, channel, botId) {
  return snowflake(message?.id) && message.author?.id === botId &&
    !message.webhookId && !message.webhook_id &&
    message.channelId === channel.id && message.guildId === channel.guildId &&
    (Number(message.flags?.bitfield ?? message.flags ?? 0) & MessageFlags.IsComponentsV2) !== 0 &&
    Array.isArray(message.components);
}
function missingMessage(error) {
  return Number(error?.code) === 10008 && (error.status === undefined || error.status === 404);
}
async function cleanChannelPage(channel, botId, before = null, assertCanEdit = () => {}) {
  assertCanEdit();
  const options = { limit: 100, cache: false };
  if (before) options.before = before;
  const batch = await channel.messages.fetch(options);
  if (!batch || typeof batch.values !== 'function') throw problem('HISTORY_UNCERTAIN');
  const messages = [...batch.values()];
  if (messages.length > 100 || messages.some(m => !snowflake(m?.id) ||
    (before && BigInt(m.id) >= BigInt(before))) ||
    new Set(messages.map(m => m.id)).size !== messages.length) throw problem('HISTORY_UNCERTAIN');
  let edited = 0;
  for (const candidate of messages) {
    if (!ownV2(candidate, channel, botId) || !stripPanelBanners(candidate.components).changed) continue;
    assertCanEdit();
    let fresh;
    try { fresh = await channel.messages.fetch({ message: candidate.id, force: true, cache: false }); }
    catch (error) { if (missingMessage(error)) continue; throw error; }
    if (!fresh || fresh.id !== candidate.id || !ownV2(fresh, channel, botId)) throw problem('MESSAGE_CONFLICT');
    const next = stripPanelBanners(fresh.components);
    if (!next.changed) continue;
    if (!next.components.length) throw problem('BANNER_ONLY_MESSAGE');
    // Keep the existing V2 flags, attachments, message ID and every other
    // component. Disallow new mentions when editing existing text.
    assertCanEdit();
    let updated;
    try {
      updated = await fresh.edit({ components: next.components, allowedMentions: { parse: [], repliedUser: false } });
    } catch (error) { if (missingMessage(error)) continue; throw error; }
    if (!updated || updated.id !== fresh.id || !ownV2(updated, channel, botId) ||
      stripPanelBanners(updated.components).changed) throw problem('MESSAGE_CONFLICT');
    edited++;
  }
  const oldest = messages.reduce((id, message) => !id || BigInt(message.id) < BigInt(id) ? message.id : id, null);
  return { before: oldest || before, done: messages.length < 100, edited };
}
async function destination(client, dir, context, key) {
  if (key !== 'trap') {
    const current = await getPublicChannel(client, dir, key);
    if (current.guild.id !== context.guild.id || current.botId !== context.botId ||
      current.channel.id !== context.layout.channelIds[key]) throw problem('GUILD_BINDING_CONFLICT');
    return current.channel;
  }
  const guard = await readJson(path.join(dir, 'server-guard.json'), 8 * 1024 * 1024);
  const id = guard?.channels?.trap;
  if (!snowflake(id) || guard.guildId !== context.guild.id || guard.botId !== context.botId ||
    Object.values(context.layout.channelIds).includes(id)) throw problem('STATE_INVALID');
  const channel = await context.guild.channels.fetch(id, { force: true });
  const me = context.guild.members.me || await context.guild.members.fetchMe();
  if (!channel || channel.id !== id || channel.guildId !== context.guild.id ||
    channel.type !== ChannelType.GuildText || channel.viewable === false ||
    !channel.permissionsFor(context.guild.roles.everyone)?.has(P.ViewChannel) ||
    ![P.ViewChannel, P.SendMessages, P.ReadMessageHistory].every(bit => channel.permissionsFor(me)?.has(bit))) {
    throw problem('PRIVATE_CHANNEL_CONFLICT');
  }
  return channel;
}
async function cleanupPanelBanners(client, options = {}) {
  const dir = dataDirectory(options);
  const assertCanEdit = options.assertCanEdit || (() => {});
  return lock(dir + ':banner-cleanup', async () => {
    assertCanEdit();
    const context = await loadLayout(client, dir);
    const file = path.join(dir, 'banner-cleanup-1.json');
    let receipt = await readJson(file, 32768);
    if (receipt === null) {
      receipt = { schema: 1, guildId: context.guild.id, botId: context.botId, channels: {} };
      await writeJson(file, receipt);
    }
    if (!receipt || receipt.schema !== 1 || receipt.guildId !== context.guild.id ||
      receipt.botId !== context.botId || !receipt.channels || Array.isArray(receipt.channels) ||
      typeof receipt.channels !== 'object' ||
      Object.entries(receipt.channels).some(([key, row]) => !KEYS.includes(key) || !row ||
        !snowflake(row.channelId) || (row.before !== null && !snowflake(row.before)) ||
        typeof row.done !== 'boolean') ||
      new Set(Object.values(receipt.channels).map(row => row.channelId)).size !== Object.keys(receipt.channels).length) {
      throw problem('STATE_INVALID');
    }
    let edited = 0;
    for (const key of KEYS) {
      try {
        assertCanEdit();
        const channel = await destination(client, dir, context, key);
        const previous = receipt.channels[key];
        if (previous && previous.channelId !== channel.id) throw problem('GUILD_BINDING_CONFLICT');
        if (previous?.done) continue;
        if (Object.entries(receipt.channels).some(([other, row]) => other !== key && row.channelId === channel.id)) {
          throw problem('GUILD_BINDING_CONFLICT');
        }
        // One bounded history page per channel per pass. A failure leaves
        // the cursor unchanged; already-edited cards are safe to revisit.
        const page = await cleanChannelPage(channel, context.botId, previous?.before || null, assertCanEdit);
        receipt.channels[key] = { channelId: channel.id, before: page.before, done: page.done };
        edited += page.edited;
        await writeJson(file, receipt);
      } catch { /* Retry only the bound, incomplete channel on the next pass. */ }
    }
    const completed = KEYS.filter(key => receipt.channels[key]?.done).length;
    return { status: completed === KEYS.length ? 'complete' : 'pending', total: KEYS.length, completed, edited };
  });
}
module.exports = { stripPanelBanners, cleanChannelPage, cleanupPanelBanners };

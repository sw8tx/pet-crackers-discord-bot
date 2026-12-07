'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SeparatorBuilder,
  StringSelectMenuBuilder, StringSelectMenuOptionBuilder, TextDisplayBuilder } = require('discord.js');
const { dataDirectory, readJson, writeJson, lock, problem, snowflake, nonce, object, now,
  componentIds, isOwnedMessage, isOwnedInteractionReply } = require('./community-core.cjs');

const PREFIXES = Object.freeze({ giveaways: 'pc:giveaway:history:', 'game-codes': 'pc:codes:history:',
  suggestions: 'pc:suggest:history:', 'suggestion-reviews': 'pc:suggest:reviews:' });
const ENTITY_FEATURE = 'suggestion-reviews';
const TTL = 15 * 60_000;
const MAX_ITEMS = 5000;
const MAX_VIEW_BYTES = 8192;
const MAX_PAGE = MAX_ITEMS - 1;
const key = value => typeof value === 'string' && /^[a-z][a-z0-9_]{0,15}$/.test(value);
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
const flags = message => Number(message?.flags?.bitfield ?? message?.flags ?? 0);
function validEntity(entity) {
  return object(entity) && entity.type === 'suggestion' && nonce(entity.id)
    && Object.keys(entity).length === 2;
}
function sameEntity(a, b) { return validEntity(a) && validEntity(b) && a.type === b.type && a.id === b.id; }

function configuration(options) {
  if (!options || !Object.hasOwn(PREFIXES, options.feature) || !Array.isArray(options.filters) ||
      !options.filters.length || options.filters.length > 10 || !Number.isInteger(options.pageSize ?? 5) ||
      (options.pageSize ?? 5) < 1 || (options.pageSize ?? 5) > 10 || typeof options.bind !== 'function' ||
      typeof options.list !== 'function' || typeof options.render !== 'function' ||
      (options.feature === ENTITY_FEATURE ? !validEntity(options.entity) : options.entity != null)) throw problem('HISTORY_CONFIG_INVALID');
  const keys = new Set();
  for (const filter of options.filters) {
    if (!object(filter) || !key(filter.value) || keys.has(filter.value) || typeof filter.label !== 'string' ||
        !filter.label.trim() || filter.label.length > 100 ||
        (filter.description !== undefined && (typeof filter.description !== 'string' || filter.description.length > 100))) throw problem('HISTORY_CONFIG_INVALID');
    keys.add(filter.value);
  }
  if (options.initialFilter !== undefined && !keys.has(options.initialFilter)) throw problem('HISTORY_CONFIG_INVALID');
  return options;
}
function viewPath(dir, feature, userId) {
  if (!Object.hasOwn(PREFIXES, feature) || !snowflake(userId)) throw problem('HISTORY_VIEW_INVALID');
  return path.join(dir, 'community-history', feature, userId + '.json');
}
function viewLock(dir, feature, userId) { return dir + ':community-history:' + feature + ':' + userId; }
function historyControlIds(feature, id, filter, page, selectable = true, entity = null) {
  if (!Object.hasOwn(PREFIXES, feature) || !nonce(id) || !key(filter) || !Number.isInteger(page) || page < 0 || page > MAX_PAGE) throw problem('HISTORY_VIEW_INVALID');
  if (feature === ENTITY_FEATURE ? !validEntity(entity) : entity !== null) throw problem('HISTORY_VIEW_INVALID');
  const prefix = PREFIXES[feature] + (entity ? entity.id + ':' : '') + id + ':' + filter + ':' + page.toString(36) + ':';
  return ['previous', 'next', 'refresh', ...(selectable ? ['filter'] : [])].map(action => prefix + action);
}
function historyAction(feature, interaction) {
  if (!Object.hasOwn(PREFIXES, feature) || typeof interaction?.customId !== 'string' || !interaction.customId.startsWith(PREFIXES[feature])) return null;
  const parts = interaction.customId.slice(PREFIXES[feature].length).split(':');
  let entity;
  if (feature === ENTITY_FEATURE) {
    if (parts.length !== 5 || !nonce(parts[0])) return null;
    entity = { type: 'suggestion', id: parts.shift() };
  }
  if (parts.length !== 4 || !nonce(parts[0]) || !key(parts[1]) || !/^[0-9a-z]{1,3}$/.test(parts[2])) return null;
  const page = parseInt(parts[2], 36);
  if (page > MAX_PAGE || page.toString(36) !== parts[2]) return null;
  if (parts[3] === 'filter' ? !interaction.isStringSelectMenu?.() : !['previous', 'next', 'refresh'].includes(parts[3]) || !interaction.isButton?.()) return null;
  return { nonce: parts[0], filter: parts[1], page, action: parts[3], ...(entity ? { entity } : {}) };
}
function interactionShape(interaction) {
  return interaction && [interaction.id, interaction.guildId, interaction.channelId, interaction.user?.id, interaction.client?.user?.id].every(snowflake)
    && interaction.user.bot !== true;
}
function assertBinding(binding, interaction, options) {
  if (!binding || ![binding.guildId, binding.channelId, binding.botId, binding.sourceMessageId].every(snowflake) ||
      binding.guildId !== interaction.guildId || binding.channelId !== interaction.channelId || binding.botId !== interaction.client.user.id ||
      !Array.isArray(binding.sourceIds) || !binding.sourceIds.length || binding.sourceIds.length > 25 ||
      binding.sourceIds.some(id => typeof id !== 'string' || !id || id.length > 100) || new Set(binding.sourceIds).size !== binding.sourceIds.length ||
      (options.feature === ENTITY_FEATURE && !sameEntity(binding.entity, options.entity))) throw problem('HISTORY_SOURCE_INVALID');
  return binding;
}
function assertPublicSource(binding, interaction) {
  if (interaction.message?.id !== binding.sourceMessageId || !isOwnedMessage(interaction.message, binding.botId, binding.sourceIds) ||
      (flags(interaction.message) & MessageFlags.Ephemeral)) throw problem('HISTORY_SOURCE_INVALID');
}
function validateView(view, options, interaction, binding, action) {
  const configured = new Set(options.filters.map(filter => filter.value));
  const at = now(options);
  if (!object(view) || view.schema !== 1 || view.feature !== options.feature || view.nonce !== action.nonce || !nonce(view.nonce) ||
      view.userId !== interaction.user.id || view.guildId !== binding.guildId || view.channelId !== binding.channelId ||
      view.botId !== binding.botId || view.sourceMessageId !== binding.sourceMessageId ||
      !snowflake(view.openInteractionId) || !snowflake(view.lastInteractionId) ||
      (view.messageId !== null && !snowflake(view.messageId)) || !timestamp(view.createdAt) || !timestamp(view.expiresAt) ||
      view.expiresAt < view.createdAt || view.createdAt > at + 5000 || view.expiresAt > at + TTL + 5000 ||
      !Number.isInteger(view.pageSize) || view.pageSize < 1 || view.pageSize > 10 ||
      !Array.isArray(view.filters) || !view.filters.length || view.filters.length > 10 ||
      new Set(view.filters).size !== view.filters.length || view.filters.some(filter => !key(filter) || !configured.has(filter)) ||
      !view.filters.includes(action.filter) || (options.feature === ENTITY_FEATURE
        ? !sameEntity(view.entity, options.entity) || !sameEntity(view.entity, action.entity)
        : view.entity != null)) throw problem('HISTORY_VIEW_INVALID');
  if (view.expiresAt <= at) throw problem('HISTORY_VIEW_EXPIRED');
  return view;
}
function matchesPrivateMessage(message, binding, expectedIds) {
  return isOwnedInteractionReply(message, binding.botId, expectedIds)
    && (message.guildId === undefined || message.guildId === null || message.guildId === binding.guildId)
    && (message.channelId === undefined || message.channelId === null || message.channelId === binding.channelId);
}
function assertPrivateSource(view, binding, interaction, action) {
  const expected = historyControlIds(view.feature, view.nonce, action.filter, action.page, view.filters.length > 1, view.entity ?? null);
  if (!expected.includes(interaction.customId) || !matchesPrivateMessage(interaction.message, binding, expected)) throw problem('HISTORY_SOURCE_INVALID');
  if (view.messageId !== null) {
    if (view.messageId !== interaction.message.id) throw problem('HISTORY_SOURCE_INVALID');
  } else {
    // A lost initial edit response may leave the exact reply ID unsaved. Only
    // Discord's metadata for this user's original public-button interaction
    // can bind the existing private reply; never create a replacement message.
    const metadata = interaction.message.interactionMetadata;
    if (metadata?.id !== view.openInteractionId || metadata.user?.id !== view.userId ||
        metadata.interactedMessageId !== view.sourceMessageId) throw problem('HISTORY_SOURCE_INVALID');
    view.messageId = interaction.message.id;
  }
}
function textSize(components) {
  return components.reduce((total, component) => total + (component.content?.length || 0)
    + textSize(component.components || []) + (component.accessory ? textSize([component.accessory]) : 0), 0);
}
function componentCount(components) {
  return components.reduce((total, component) => total + 1 + componentCount(component.components || [])
    + (component.accessory ? componentCount([component.accessory]) : 0), 0);
}
function decorate(payload, view, options, paging) {
  if (!object(payload) || !Array.isArray(payload.components) || !payload.components.length || componentIds(payload).length ||
      payload.content !== undefined || payload.embeds !== undefined || payload.files !== undefined || payload.attachments !== undefined) throw problem('HISTORY_RENDER_FAILED');
  const ids = historyControlIds(view.feature, view.nonce, paging.filter, paging.page, view.filters.length > 1, view.entity ?? null);
  const components = [...payload.components,
    new SeparatorBuilder().setDivider(true).toJSON(),
    new TextDisplayBuilder().setContent(`-# Page ${paging.page + 1} of ${paging.totalPages} · ${paging.total} result${paging.total === 1 ? '' : 's'} · Updated <t:${Math.floor(paging.checkedAt / 1000)}:R>`).toJSON(),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(ids[0]).setLabel('Previous').setStyle(ButtonStyle.Secondary).setEmoji({ name: '◀️' }).setDisabled(paging.page === 0),
      new ButtonBuilder().setCustomId(ids[1]).setLabel('Next').setStyle(ButtonStyle.Secondary).setEmoji({ name: '▶️' }).setDisabled(paging.page + 1 >= paging.totalPages),
      new ButtonBuilder().setCustomId(ids[2]).setLabel('Refresh').setStyle(ButtonStyle.Secondary).setEmoji({ name: '🔄' }),
    ).toJSON()];
  if (view.filters.length > 1) {
    const menu = new StringSelectMenuBuilder().setCustomId(ids[3]).setPlaceholder('Choose a view').setMinValues(1).setMaxValues(1)
      .addOptions(options.filters.filter(filter => view.filters.includes(filter.value)).map(filter => {
        const option = new StringSelectMenuOptionBuilder().setValue(filter.value).setLabel(filter.label).setDefault(filter.value === paging.filter);
        if (filter.description) option.setDescription(filter.description);
        if (filter.emoji) option.setEmoji(filter.emoji);
        return option;
      }));
    components.push(new ActionRowBuilder().addComponents(menu).toJSON());
  }
  if (textSize(components) > 4000 || componentCount(components) > 40) throw problem('HISTORY_RENDER_FAILED');
  return { flags: MessageFlags.IsComponentsV2, components, allowedMentions: { parse: [], repliedUser: false } };
}
async function pagePayload(view, options, binding, filter, requestedPage) {
  const ids = await options.list({ filter, userId: view.userId, binding });
  if (!Array.isArray(ids) || ids.length > MAX_ITEMS || ids.some(id => !nonce(id)) || new Set(ids).size !== ids.length) throw problem('HISTORY_DATA_UNAVAILABLE');
  const totalPages = Math.max(1, Math.ceil(ids.length / view.pageSize));
  const page = Math.max(0, Math.min(requestedPage, totalPages - 1));
  const paging = { filter, page, total: ids.length, totalPages, checkedAt: now(options) };
  if (!timestamp(paging.checkedAt)) throw problem('HISTORY_DATA_UNAVAILABLE');
  const content = await options.render({ ...paging, ids: ids.slice(page * view.pageSize, (page + 1) * view.pageSize),
    userId: view.userId, binding });
  return { payload: decorate(content, view, options, paging), paging };
}
function notice(error) {
  const code = error?.code;
  return code === 'HISTORY_VIEW_EXPIRED' ? 'This private view has expired. Open it again from the channel’s current panel.'
    : code === 'HISTORY_REPLAY' ? 'That navigation action was already handled. Use the controls on your current private view.'
    : ['HISTORY_VIEW_INVALID', 'HISTORY_SOURCE_INVALID'].includes(code) ? 'This private view no longer matches your current session. Open a fresh view from the channel panel.'
    : 'This history could not be loaded right now. Use Refresh, or open a fresh view from the channel panel.';
}
async function explain(interaction, error, navigation) {
  const payload = { flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    components: [new TextDisplayBuilder().setContent(notice(error)).toJSON()], allowedMentions: { parse: [], repliedUser: false } };
  if (navigation) await interaction.followUp(payload);
  else { payload.flags = MessageFlags.IsComponentsV2; await interaction.editReply(payload); }
}
async function editAndBind(interaction, payload, expectedIds, binding, view, filename) {
  let message;
  try { message = await interaction.editReply(payload); }
  catch (error) {
    // GET can reconcile an edit whose response was lost. Never retry by making
    // a new reply, and never adopt a different/public message.
    if (typeof interaction.fetchReply === 'function') {
      try { message = await interaction.fetchReply(); } catch { /* Leave the durable view available for an exact metadata-bound click. */ }
    }
    if (!matchesPrivateMessage(message, binding, expectedIds) || (view.messageId && message.id !== view.messageId)) throw error;
  }
  if (!matchesPrivateMessage(message, binding, expectedIds) || (view.messageId && message.id !== view.messageId)) throw problem('HISTORY_SOURCE_INVALID');
  if (view.messageId !== message.id) { view.messageId = message.id; await writeJson(filename, view); }
}

// Callers provide only local binding/index readers and a read-only page
// renderer. The helper owns ephemeral replies, source binding and navigation;
// it never writes a feature's records or creates public messages.
async function openCommunityHistory(interaction, options) {
  if (!interactionShape(interaction) || interaction.replied || (interaction.deferred && interaction.ephemeral !== true)) return false;
  let acknowledged = interaction.deferred === true;
  const acknowledgement = acknowledged ? Promise.resolve({ ok: true }) : interaction.deferReply({ flags: MessageFlags.Ephemeral })
    .then(() => { acknowledged = true; return { ok: true }; }, error => ({ ok: false, error }));
  let editing = false;
  try {
    configuration(options);
    const dir = dataDirectory(options);
    await lock(viewLock(dir, options.feature, interaction.user.id), async () => {
      const ack = await acknowledgement; if (!ack.ok) throw ack.error;
      const binding = assertBinding(await options.bind(), interaction, options);
      assertPublicSource(binding, interaction);
      const createdAt = now(options);
      if (!timestamp(createdAt) || !timestamp(createdAt + TTL)) throw problem('HISTORY_DATA_UNAVAILABLE');
      const view = { schema: 1, feature: options.feature, nonce: crypto.randomBytes(12).toString('hex'), userId: interaction.user.id,
        guildId: binding.guildId, channelId: binding.channelId, botId: binding.botId, sourceMessageId: binding.sourceMessageId,
        openInteractionId: interaction.id, lastInteractionId: interaction.id, messageId: null,
        createdAt, expiresAt: createdAt + TTL, filters: options.filters.map(filter => filter.value), pageSize: options.pageSize ?? 5,
        ...(options.feature === ENTITY_FEATURE ? { entity: { type: 'suggestion', id: options.entity.id } } : {}) };
      const filename = viewPath(dir, options.feature, view.userId);
      const filter = options.initialFilter ?? view.filters[0];
      const { payload, paging } = await pagePayload(view, options, binding, filter, 0);
      await writeJson(filename, view);
      editing = true;
      await editAndBind(interaction, payload, historyControlIds(view.feature, view.nonce, filter, paging.page, view.filters.length > 1, view.entity ?? null), binding, view, filename);
    });
  } catch (error) {
    if (!acknowledged) await acknowledgement;
    if (acknowledged && !editing) await explain(interaction, error, false).catch(() => {});
  }
  return true;
}
async function handleCommunityHistoryInteraction(interaction, options) {
  const action = historyAction(options?.feature, interaction);
  if (!action || !interactionShape(interaction) || interaction.deferred || interaction.replied) return false;
  let acknowledged = false; let editing = false;
  const acknowledgement = interaction.deferUpdate().then(() => { acknowledged = true; return { ok: true }; }, error => ({ ok: false, error }));
  try {
    configuration(options);
    const dir = dataDirectory(options);
    await lock(viewLock(dir, options.feature, interaction.user.id), async () => {
      const ack = await acknowledgement; if (!ack.ok) throw ack.error;
      const filename = viewPath(dir, options.feature, interaction.user.id);
      const raw = await readJson(filename, MAX_VIEW_BYTES);
      // Scoped views may load one record only after the saved actor and entity
      // match the clicked controls. A forged entity must never reach bind().
      if (options.feature === ENTITY_FEATURE && (!object(raw) || raw.schema !== 1 || raw.feature !== ENTITY_FEATURE ||
          raw.nonce !== action.nonce || raw.userId !== interaction.user.id || raw.guildId !== interaction.guildId ||
          raw.channelId !== interaction.channelId || raw.botId !== interaction.client.user.id ||
          !sameEntity(raw.entity, options.entity) || !sameEntity(raw.entity, action.entity))) throw problem('HISTORY_SOURCE_INVALID');
      const binding = assertBinding(await options.bind(), interaction, options);
      const view = validateView(raw, options, interaction, binding, action);
      assertPrivateSource(view, binding, interaction, action);
      if (BigInt(interaction.id) <= BigInt(view.lastInteractionId)) throw problem('HISTORY_REPLAY');
      let filter = action.filter;
      let page = action.page;
      if (action.action === 'filter') {
        if (interaction.values?.length !== 1 || !view.filters.includes(interaction.values[0])) throw problem('HISTORY_SOURCE_INVALID');
        filter = interaction.values[0]; page = 0;
      } else if (action.action === 'previous') page--;
      else if (action.action === 'next') page++;
      const { payload, paging } = await pagePayload(view, options, binding, filter, page);
      view.lastInteractionId = interaction.id;
      view.expiresAt = paging.checkedAt + TTL;
      if (!timestamp(view.expiresAt)) throw problem('HISTORY_DATA_UNAVAILABLE');
      await writeJson(filename, view);
      editing = true;
      await editAndBind(interaction, payload, historyControlIds(view.feature, view.nonce, filter, paging.page, view.filters.length > 1, view.entity ?? null), binding, view, filename);
    });
  } catch (error) {
    if (!acknowledged) await acknowledgement;
    if (acknowledged && !editing) await explain(interaction, error, true).catch(() => {});
  }
  return true;
}

module.exports = { historyControlIds, historyAction, openCommunityHistory, handleCommunityHistoryInteraction };

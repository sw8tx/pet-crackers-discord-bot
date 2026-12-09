'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { ChannelType, MessageFlags, OverwriteType, PermissionFlagsBits: P } = require('discord.js');
const { dataDirectory, readJson, writeJson, lock, problem, safeCode, snowflake, nonce, object, now, loadLayout,
  isOwnedMessage, isOwnedInteractionReply, ensurePublicPanel } = require('./community-core.cjs');
const { readEmojiIds } = require('./community-theme.cjs');
const { assertCurrentAdministrator } = require('./admin-authority.cjs');
const { SUPPORT_TICKET_UI_VERSION, SUPPORT_HISTORY_LIMIT, SUPPORT_RECORD_MAX_BYTES, newSupportWorkflow,
  ensureSupportWorkflow, validateSupportWorkflow, appendSupportEvent, assertSupportHistoryCapacity,
  normalizeSupportNote, assertSupportRecordBudget, assertSupportCloseBudget } = require('./support-workflow.cjs');
const { SUPPORT_VERSION: VERSION, SUPPORT_PANEL_VERSION, SUPPORT_IDS: IDS, SUPPORT_AREAS: AREAS, SUPPORT_LIMITS: LIMITS,
  ticketIds, historyIds, buildSupportPanel, buildSupportModal, buildSupportAiModal, buildSupportActionModal, buildSupportTicket,
  buildSupportHistory, buildSupportHelp, buildSupportStatus } = require('./support-content.cjs');
const { askSupportAi, sanitizedQuestion, reserveAiRequest, aiNotice } = require('./support-ai.cjs');
const { getUserLocale } = require('./languages.cjs');

const ORIGINAL_PANEL_IDS = [IDS.select, IDS.mine, IDS.help];
const LEGACY_PANEL_IDS = [IDS.select, IDS.ingame, IDS.mine, IDS.help, IDS.ai];
const PANEL_IDS = [...LEGACY_PANEL_IDS, IDS.team];
const APPLICATION_PORTAL_OLD_IDS = ['pc:apply:tester', 'pc:apply:creator', 'pc:apply:mine', IDS.select, IDS.ingame, IDS.ai];
const APPLICATION_PORTAL_IDS = [...APPLICATION_PORTAL_OLD_IDS, IDS.team];
const panelOwned = (message, botId) => isOwnedMessage(message, botId, PANEL_IDS) ||
  isOwnedMessage(message, botId, LEGACY_PANEL_IDS) || isOwnedMessage(message, botId, ORIGINAL_PANEL_IDS);
const portalOwned = (message, botId) => isOwnedMessage(message, botId, APPLICATION_PORTAL_IDS) ||
  isOwnedMessage(message, botId, APPLICATION_PORTAL_OLD_IDS);
const FORM_TTL = 15 * 60_000;
const READ = P.ViewChannel | P.ReadMessageHistory;
const WRITE = P.SendMessages | P.AttachFiles;
const THREADS = P.CreatePublicThreads | P.CreatePrivateThreads | P.SendMessagesInThreads;
const BOT = READ | WRITE | P.ManageChannels;
const REQUIRED = [P.ViewChannel, P.ReadMessageHistory, P.SendMessages, P.AttachFiles, P.ManageChannels,
  P.ManageRoles, P.CreatePublicThreads, P.CreatePrivateThreads, P.SendMessagesInThreads];
const EXTRA_CODES = ['SUPPORT_PENDING', 'SUPPORT_LIMIT', 'SUPPORT_CAPACITY', 'SUPPORT_BUSY', 'SUPPORT_FORM_INVALID', 'SUPPORT_FORM_EXPIRED',
  'SUPPORT_FORBIDDEN', 'SUPPORT_CLAIM_CONFLICT', 'SUPPORT_CHANNEL_CONFLICT', 'SUPPORT_CREATE_UNCERTAIN',
  'SUPPORT_HISTORY_LIMIT', 'SUPPORT_RECORD_CAPACITY', 'SUPPORT_VIEW_INVALID', 'ADMIN_REQUIRED', 'ADMIN_STATE_UNCERTAIN',
  'AI_INVALID', 'AI_NOT_CONFIGURED', 'AI_RATE_LIMITED', 'AI_API_UNAVAILABLE'];
const indexPath = dir => path.join(dir, 'support-desk.json');
const ticketLock = (dir, id) => dir + ':support-ticket:' + id;
const randomNonce = () => crypto.randomBytes(12).toString('hex');
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
const nullableId = value => value === null || snowflake(value);
const rejected = error => [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(error?.status);
function recordPath(dir, id) {
  if (!nonce(id)) throw problem('STATE_INVALID');
  return path.join(dir, 'support-desk', 'tickets', id + '.json');
}
function validateState(state) {
  if (!object(state) || state.schema !== 1 || state.version !== VERSION || !snowflake(state.guildId) || !snowflake(state.channelId) ||
      !snowflake(state.messageId) || !nullableId(state.categoryId) || typeof state.categoryAttempted !== 'boolean' ||
      (state.categoryId && !state.categoryAttempted) || !object(state.active) || !object(state.latest) || !object(state.forms) ||
      !object(state.pendingReopens) || Object.keys(state.active).length > 500 || Object.keys(state.latest).length > 10000 ||
      Object.keys(state.forms).length > 500 || Object.keys(state.pendingReopens).length > 500 ||
      !Number.isSafeInteger(state.ticketCount) || state.ticketCount < Object.keys(state.latest).length || state.ticketCount > 10000 ||
      (state.portalMessageId !== undefined && state.portalMessageId !== null && !snowflake(state.portalMessageId)) ||
      (state.rescueMessageId !== undefined && state.rescueMessageId !== null && !snowflake(state.rescueMessageId)) ||
      (state.rescuePreviousMessageId !== undefined && state.rescuePreviousMessageId !== null && !snowflake(state.rescuePreviousMessageId)) ||
      (state.scanAfter !== null && !nonce(state.scanAfter)) ||
      (state.migrationAfter !== undefined && state.migrationAfter !== null && !nonce(state.migrationAfter))) throw problem('STATE_INVALID');
  const active = new Set();
  for (const [userId, id] of Object.entries(state.active)) {
    if (!snowflake(userId) || !nonce(id) || active.has(id) || state.latest[userId] !== id) throw problem('STATE_INVALID');
    active.add(id);
  }
  for (const [userId, id] of Object.entries(state.latest)) if (!snowflake(userId) || !nonce(id)) throw problem('STATE_INVALID');
  for (const [userId, form] of Object.entries(state.forms)) {
    if (!snowflake(userId) || !object(form) || form.userId !== userId || !nonce(form.nonce) || !Object.hasOwn(AREAS, form.kind) ||
        form.guildId !== state.guildId || form.channelId !== state.channelId ||
        ![state.messageId, state.portalMessageId, state.rescueMessageId, state.rescuePreviousMessageId].includes(form.messageId) || !timestamp(form.expiresAt)) throw problem('STATE_INVALID');
  }
  for (const [userId, intent] of Object.entries(state.pendingReopens)) {
    if (!snowflake(userId) || !object(intent) || !nonce(intent.nonce) || state.active[userId] !== intent.nonce ||
        !snowflake(intent.actorId) || !snowflake(intent.interactionId) || !timestamp(intent.at)) throw problem('STATE_INVALID');
  }
  if (state.aiForms !== undefined) {
    if (!object(state.aiForms) || Object.keys(state.aiForms).length > 500) throw problem('STATE_INVALID');
    for (const [userId, form] of Object.entries(state.aiForms)) {
      if (!snowflake(userId) || !object(form) || form.userId !== userId || !nonce(form.nonce) ||
          form.guildId !== state.guildId || !snowflake(form.channelId) || !snowflake(form.messageId) ||
          (form.ticketNonce !== null && !nonce(form.ticketNonce)) || !timestamp(form.expiresAt)) throw problem('STATE_INVALID');
    }
  }
  if (state.actionForms !== undefined) {
    if (!object(state.actionForms) || Object.keys(state.actionForms).length > 500) throw problem('STATE_INVALID');
    for (const [userId, form] of Object.entries(state.actionForms)) {
      if (!object(form) || form.userId !== userId || !snowflake(userId) || !nonce(form.nonce) || !nonce(form.ticketNonce) ||
          !['request_info', 'add_details'].includes(form.action) || form.guildId !== state.guildId ||
          !snowflake(form.channelId) || !snowflake(form.messageId) || !timestamp(form.expiresAt)) throw problem('STATE_INVALID');
    }
  }
  if (state.historyViews !== undefined) {
    if (!object(state.historyViews) || Object.keys(state.historyViews).length > 500) throw problem('STATE_INVALID');
    for (const [userId, view] of Object.entries(state.historyViews)) {
      if (!object(view) || view.userId !== userId || !snowflake(userId) || !nonce(view.nonce) || !nonce(view.ticketNonce) ||
          view.guildId !== state.guildId || !snowflake(view.channelId) || !snowflake(view.sourceMessageId) ||
          !nullableId(view.messageId) || !nullableId(view.lastActionId) || !timestamp(view.createdAt) || !timestamp(view.expiresAt) ||
          view.expiresAt - view.createdAt !== FORM_TTL || !Number.isSafeInteger(view.entryCount) || view.entryCount < 0 || view.entryCount > SUPPORT_HISTORY_LIMIT ||
          !Number.isSafeInteger(view.page) || view.page < 0 || view.page > view.entryCount ||
          (view.renderedPage !== undefined && (view.messageId === null ? view.renderedPage !== null
            : !Number.isSafeInteger(view.renderedPage) || view.renderedPage < 0 || view.renderedPage > view.entryCount))) throw problem('STATE_INVALID');
    }
  }
  return state;
}
async function bound(client, dir) {
  const context = await loadLayout(client, dir);
  const saved = await readJson(indexPath(dir), 4 * 1024 * 1024);
  if (!saved) throw problem('SUPPORT_PENDING');
  const state = validateState(saved);
  if (state.guildId !== context.guild.id || state.channelId !== context.layout.channelIds.support) throw problem('GUILD_BINDING_CONFLICT');
  return { ...context, state };
}
async function updateState(client, dir, action) {
  return lock(dir + ':support-state', async () => {
    const context = await bound(client, dir);
    const result = await action(context.state, context);
    validateState(context.state);
    await writeJson(indexPath(dir), context.state);
    return result;
  });
}
function validateRecord(record, id, state) {
  if (!object(record) || record.schema !== 1 || record.version !== VERSION || !nonce(id) || record.nonce !== id ||
      record.guildId !== state.guildId || record.sourceChannelId !== state.channelId || record.sourceMessageId !== state.messageId ||
      !snowflake(record.userId) || !Object.hasOwn(AREAS, record.kind) || !timestamp(record.createdAt) ||
      !['preparing', 'open', 'closing', 'closed', 'reopening'].includes(record.status) ||
      !nullableId(record.channelId) || !nullableId(record.messageId) || typeof record.channelAttempted !== 'boolean' ||
      typeof record.messageAttempted !== 'boolean' || (record.channelId && !record.channelAttempted) ||
      (record.messageId && (!record.channelId || !record.messageAttempted)) ||
      (record.status !== 'preparing' && (!record.channelId || !record.messageId)) ||
      !nullableId(record.assigneeId) || !nullableId(record.lastActorId) || !nullableId(record.lastActionId) ||
      !Number.isSafeInteger(record.revision) || record.revision < 0 ||
      (record.renderedRevision !== null && (!Number.isSafeInteger(record.renderedRevision) || record.renderedRevision < 0 || record.renderedRevision > record.revision))) throw problem('STATE_INVALID');
  for (const [key, limit] of Object.entries(LIMITS)) if (typeof record[key] !== 'string' || record[key].length > limit || (key !== 'username' && !record[key].trim())) throw problem('STATE_INVALID');
  if (record.workflow !== undefined) validateSupportWorkflow(record.workflow, record.userId);
  return record;
}
async function readRecord(dir, id, state) { return validateRecord(await readJson(recordPath(dir, id), SUPPORT_RECORD_MAX_BYTES), id, state); }
async function saveRecord(dir, record) {
  assertSupportRecordBudget(record);
  await writeJson(recordPath(dir, record.nonce), record);
}
async function noOrphans(dir) {
  let directory;
  try { directory = await fs.opendir(path.join(dir, 'support-desk', 'tickets')); if (await directory.read()) throw problem('STATE_INVALID'); }
  catch (error) { if (error.code !== 'ENOENT') throw problem('STATE_INVALID'); }
  finally { if (directory) await directory.close(); }
}
function isAdmin(interaction, guild) { return interaction.user.id === guild.ownerId || interaction.memberPermissions?.has(P.Administrator) === true; }
function publicSource(interaction, context) {
  if (interaction.guildId !== context.state.guildId || interaction.channelId !== context.state.channelId) throw problem('SUPPORT_FORM_INVALID');
  const canonical = interaction.message?.id === context.state.messageId && panelOwned(interaction.message, context.botId);
  const combined = context.state.portalMessageId && interaction.message?.id === context.state.portalMessageId &&
    portalOwned(interaction.message, context.botId);
  const rescue = [context.state.rescueMessageId, context.state.rescuePreviousMessageId]
    .some(id => id && interaction.message?.id === id && panelOwned(interaction.message, context.botId));
  if (!canonical && !combined && !rescue) throw problem('SUPPORT_FORM_INVALID');
}
function privateSource(interaction, record, botId) {
  if (interaction.guildId !== record.guildId || interaction.channelId !== record.channelId || interaction.message?.id !== record.messageId ||
      !ownedTicket(interaction.message, botId, record.nonce)) throw problem('SUPPORT_FORM_INVALID');
}
function ownedTicket(message, botId, id) {
  return isOwnedMessage(message, botId, ticketIds(id)) ||
    isOwnedMessage(message, botId, ticketIds(id, { previous: true })) ||
    isOwnedMessage(message, botId, ticketIds(id, { legacy: true }));
}
async function authorizeTicket(interaction, context, record, administratorOnly = false, readOnly = false) {
  let authority;
  if (administratorOnly || interaction.user.id !== record.userId) {
    authority = await assertCurrentAdministrator(context.guild, interaction.user.id);
    const channel = await refreshTicketSurface(context, record, record.status === 'closed', readOnly);
    await summary(channel, record, context.botId);
  }
  // The original summary (and any fresh staff lookup) may await Discord while
  // the channel changes. Check the final private destination for every actor.
  const surface = await inspectTicketSurface(context, record, record.status === 'closed', readOnly);
  const assertAccess = () => { authority?.assertCurrent(); surface.assertCurrent(); };
  assertAccess();
  return assertAccess;
}
async function permissions(guild) {
  const me = guild.members.me || await guild.members.fetchMe();
  if (!me || !REQUIRED.every(bit => me.permissions?.has(bit))) throw problem('MISSING_PERMISSIONS');
}
function overwrites(guildId, botId, userId, closed = false) {
  return [{ id: guildId, type: OverwriteType.Role, allow: 0n, deny: P.ViewChannel },
    { id: botId, type: OverwriteType.Member, allow: BOT, deny: 0n },
    ...(userId ? [{ id: userId, type: OverwriteType.Member, allow: READ | (closed ? 0n : WRITE), deny: THREADS | (closed ? WRITE : 0n) }] : [])];
}
function privateChannel(channel, context, userId, closed = false, readOnly = false) {
  const expected = overwrites(context.guild.id, context.botId, userId, closed);
  const actual = channel?.permissionOverwrites?.cache;
  if (!channel || channel.guildId !== context.guild.id || channel.type !== (userId ? ChannelType.GuildText : ChannelType.GuildCategory) ||
      !actual || actual.size !== expected.length || channel.permissionsFor(context.guild.roles.everyone)?.has(P.ViewChannel)) throw problem('SUPPORT_CHANNEL_CONFLICT');
  for (const item of expected) {
    const found = actual.get(item.id);
    if (!found || found.type !== item.type || found.allow?.bitfield !== item.allow || found.deny?.bitfield !== item.deny) throw problem('SUPPORT_CHANNEL_CONFLICT');
  }
  const required = readOnly ? [P.ViewChannel, P.ReadMessageHistory]
    : [P.ViewChannel, P.ReadMessageHistory, P.SendMessages, P.ManageChannels, P.ManageRoles];
  if (!required.every(bit => channel.permissionsFor(context.guild.members.me)?.has(bit))) throw problem('MISSING_PERMISSIONS');
  return channel;
}
async function freshChannels(context, requireSource = true) {
  const all = await context.guild.channels.fetch();
  if (!all || typeof all.values !== 'function' || (requireSource && !all.has(context.state.channelId))) throw problem('SUPPORT_CHANNEL_CONFLICT');
  for (const channel of all.values()) if (!snowflake(channel?.id) || channel.guildId !== context.guild.id) throw problem('SUPPORT_CHANNEL_CONFLICT');
  return all;
}
async function ensureCategory(client, dir) {
  return lock(dir + ':support-category', async () => {
    const context = await bound(client, dir);
    const { state, guild, botId } = context;
    await permissions(guild);
    const all = await freshChannels(context);
    if (state.categoryId) {
      if (!all.has(state.categoryId)) throw problem('SAVED_CHANNEL_UNAVAILABLE');
      return privateChannel(all.get(state.categoryId), context);
    }
    const matches = [...all.values()].filter(channel => channel.name === 'Support Tickets');
    if (matches.length > 1 || (matches.length && !state.categoryAttempted)) throw problem('SUPPORT_CHANNEL_CONFLICT');
    let category = matches[0];
    if (!category) {
      if (state.categoryAttempted) throw problem('SUPPORT_CREATE_UNCERTAIN');
      await updateState(client, dir, current => { current.categoryAttempted = true; });
      try { category = await guild.channels.create({ name: 'Support Tickets', type: ChannelType.GuildCategory,
        permissionOverwrites: overwrites(guild.id, botId), reason: 'Requested private Pet Crackers support tickets' }); }
      catch (error) {
        if (rejected(error)) await updateState(client, dir, current => { current.categoryAttempted = false; });
        throw error;
      }
    }
    if (!snowflake(category?.id)) throw problem('SUPPORT_CHANNEL_CONFLICT');
    privateChannel(category, context);
    await updateState(client, dir, current => { current.categoryId = category.id; });
    return category;
  });
}
const marker = record => 'Pet Crackers support ticket ' + record.nonce + ' | opener ' + record.userId;
function ticketChannel(channel, record, context, closed = false, readOnly = false) {
  if (!channel || (record.channelId && channel.id !== record.channelId) ||
      channel.parentId !== context.state.categoryId || channel.topic !== marker(record)) throw problem('SUPPORT_CHANNEL_CONFLICT');
  return privateChannel(channel, context, record.userId, closed, readOnly);
}
async function inspectTicketSurface(context, record, closed, readOnly = false) {
  const cache = context.guild.channels.cache;
  const [category, channel] = await Promise.all([
    context.guild.channels.fetch(context.state.categoryId, { force: true }),
    context.guild.channels.fetch(record.channelId, { force: true }),
  ]);
  if (!category || !channel) throw problem('SAVED_CHANNEL_UNAVAILABLE');
  if (category.id !== context.state.categoryId || channel.id !== record.channelId) throw problem('SUPPORT_CHANNEL_CONFLICT');
  const assertCurrent = () => {
    if (category.id !== context.state.categoryId) throw problem('SUPPORT_CHANNEL_CONFLICT');
    privateChannel(category, context, undefined, false, readOnly);
    ticketChannel(channel, record, context, closed, readOnly);
    if (cache && context.guild.channels.cache !== cache) throw problem('SUPPORT_CHANNEL_CONFLICT');
    // Forced SDK reads populate this cache. A deletion while the other read
    // finishes must not turn a removed category into an uncached valid source.
    if (cache && (!cache.has(context.state.categoryId) || !cache.has(record.channelId))) throw problem('SAVED_CHANNEL_UNAVAILABLE');
    const currentCategory = cache?.get?.(context.state.categoryId); const currentChannel = cache?.get?.(record.channelId);
    if (currentCategory) {
      if (currentCategory.id !== context.state.categoryId) throw problem('SUPPORT_CHANNEL_CONFLICT');
      privateChannel(currentCategory, context, undefined, false, readOnly);
    }
    if (currentChannel) ticketChannel(currentChannel, record, context, closed, readOnly);
  };
  // Only the fresh source reads above establish a private destination. Later
  // known SDK changes may invalidate it before a saved action or private reply.
  assertCurrent();
  return { channel, assertCurrent };
}
async function refreshTicketSurface(context, record, closed, readOnly = false) {
  return (await inspectTicketSurface(context, record, closed, readOnly)).channel;
}
async function renderSurface(client, dir, record, status) {
  const context = await bound(client, dir);
  await permissions(context.guild);
  return refreshTicketSurface(context, record, status === 'closed');
}
async function loadTicket(client, dir, record, allowClosed = false, readOnly = false) {
  const context = await bound(client, dir);
  if (!readOnly) await permissions(context.guild);
  // The ticket already has an exact private category/channel/topic binding.
  // Removing its original public channel must not strand a saved close or
  // reopen transition, or prevent the opener from archiving this ticket.
  const all = await freshChannels(context, false);
  if (!all.has(context.state.categoryId) || !all.has(record.channelId)) throw problem('SAVED_CHANNEL_UNAVAILABLE');
  privateChannel(all.get(context.state.categoryId), context, undefined, false, readOnly);
  const channel = all.get(record.channelId);
  let closed = false;
  try { ticketChannel(channel, record, context, false, readOnly); }
  catch (error) {
    if (!allowClosed || error.code !== 'SUPPORT_CHANNEL_CONFLICT') throw error;
    ticketChannel(channel, record, context, true, readOnly); closed = true;
  }
  return { ...context, channel, closed };
}
async function ensureTicket(client, dir, record) {
  await ensureCategory(client, dir);
  const context = await bound(client, dir);
  const all = await freshChannels(context);
  privateChannel(all.get(context.state.categoryId), context);
  if (record.channelId) {
    if (!all.has(record.channelId)) throw problem('SAVED_CHANNEL_UNAVAILABLE');
    return ticketChannel(all.get(record.channelId), record, context);
  }
  const matches = [...all.values()].filter(channel => channel.topic === marker(record));
  if (matches.length > 1 || (matches.length && !record.channelAttempted)) throw problem('SUPPORT_CHANNEL_CONFLICT');
  let channel = matches[0];
  if (!channel) {
    if (record.channelAttempted) throw problem('SUPPORT_CREATE_UNCERTAIN');
    record.channelAttempted = true; await saveRecord(dir, record);
    try { channel = await context.guild.channels.create({ name: 'support-' + record.nonce.slice(0, 12), type: ChannelType.GuildText,
      parent: context.state.categoryId, topic: marker(record), permissionOverwrites: overwrites(context.guild.id, context.botId, record.userId),
      reason: 'Requested private Pet Crackers support ticket' }); }
    catch (error) {
      if (rejected(error)) { record.channelAttempted = false; await saveRecord(dir, record); }
      throw error;
    }
  }
  if (!snowflake(channel?.id)) throw problem('SUPPORT_CHANNEL_CONFLICT');
  ticketChannel(channel, record, context);
  record.channelId = channel.id; await saveRecord(dir, record);
  return channel;
}
async function summary(channel, record, botId) {
  if (record.messageId) {
    let message;
    try { message = await channel.messages.fetch({ message: record.messageId, force: true, cache: false }); }
    catch (error) {
      if (Number(error?.code) === 10008 && (error.status === undefined || error.status === 404)) throw problem('MESSAGE_UNAVAILABLE');
      throw error;
    }
    if (!message) throw problem('HISTORY_UNCERTAIN');
    if (message.id !== record.messageId || !ownedTicket(message, botId, record.nonce)) throw problem('MESSAGE_CONFLICT');
    return message;
  }
  if (!record.messageAttempted) return null;
  // During upgrade an uncertain old send may have the original four controls.
  // One complete, bounded scan reconciles both exact owned control sets.
  const found = new Map(); const seen = new Set(); let before;
  for (let page = 0; page < 10; page++) {
    const batch = await channel.messages.fetch({ limit: 100, cache: false, ...(before ? { before } : {}) });
    if (!batch || typeof batch.values !== 'function') throw problem('HISTORY_UNCERTAIN');
    const rows = [...batch.values()];
    if (rows.length > 100 || rows.some(item => !snowflake(item?.id) || seen.has(item.id))) throw problem('HISTORY_UNCERTAIN');
    for (const item of rows) { seen.add(item.id); if (ownedTicket(item, botId, record.nonce)) found.set(item.id, item); }
    if (found.size > 1) throw problem('AMBIGUOUS_EXISTING_MESSAGE');
    if (rows.length < 100) return found.values().next().value || null;
    const oldest = rows.reduce((id, item) => BigInt(item.id) < BigInt(id) ? item.id : id, rows[0].id);
    if (before && BigInt(oldest) >= BigInt(before)) throw problem('HISTORY_UNCERTAIN');
    before = oldest;
  }
  throw problem('HISTORY_UNCERTAIN');
}
async function render(client, dir, record, channel, options, status = record.status) {
  let message = await summary(channel, record, client.user.id);
  const legacy = record.workflow === undefined;
  const workflow = ensureSupportWorkflow(record, now(options));
  if (legacy) await saveRecord(dir, record);
  const payload = buildSupportTicket({ ...record, status }, options);
  if (!message) {
    if (record.messageAttempted || record.messageId) throw problem('MESSAGE_CREATE_UNCERTAIN');
    record.messageAttempted = true; await saveRecord(dir, record);
    try { channel = await renderSurface(client, dir, record, status); }
    catch (error) {
      record.messageAttempted = false; await saveRecord(dir, record);
      throw error;
    }
    try { message = await channel.send({ ...payload, nonce: record.nonce, enforceNonce: true }); }
    catch (error) {
      if (rejected(error)) { record.messageAttempted = false; await saveRecord(dir, record); }
      throw error;
    }
    if (!isOwnedMessage(message, client.user.id, ticketIds(record.nonce))) throw problem('MESSAGE_CONFLICT');
    record.messageId = message.id;
  } else {
    await renderSurface(client, dir, record, status);
    if (!record.messageId) { record.messageId = message.id; await saveRecord(dir, record); }
    if (record.renderedRevision !== record.revision || status !== record.status || workflow.uiVersion !== SUPPORT_TICKET_UI_VERSION) {
      const edited = await message.edit(payload);
      if (edited?.id !== record.messageId || !isOwnedMessage(edited, client.user.id, ticketIds(record.nonce))) throw problem('MESSAGE_CONFLICT');
    }
  }
  workflow.uiVersion = SUPPORT_TICKET_UI_VERSION;
  record.renderedRevision = record.revision; await saveRecord(dir, record);
}
async function finishClose(client, dir, record, options) {
  // Recovery uses the already saved actor/action. Confirm that its final event
  // fits before any permission write, without inventing a new close decision.
  assertSupportCloseBudget(record, now(options));
  let context = await loadTicket(client, dir, record, true);
  await summary(context.channel, record, context.botId);
  context = await loadTicket(client, dir, record, true);
  if (!context.closed) await context.channel.permissionOverwrites.edit(record.userId, {
    SendMessages: false, AttachFiles: false, CreatePublicThreads: false, CreatePrivateThreads: false, SendMessagesInThreads: false,
  }, { type: OverwriteType.Member, reason: 'Support ticket closed by its opener or a server administrator' });
  if (!(await loadTicket(client, dir, record, true)).closed) throw problem('SUPPORT_CHANNEL_CONFLICT');
  if (record.lastActorId && record.lastActionId) {
    appendSupportEvent(record, { id: 'i:' + record.lastActionId, kind: 'closed', actorId: record.lastActorId, at: now(options), text: '' });
    await saveRecord(dir, record);
  }
  await render(client, dir, record, context.channel, options, 'closed');
  record.status = 'closed'; await saveRecord(dir, record);
  await updateState(client, dir, state => {
    if (state.active[record.userId] === record.nonce) delete state.active[record.userId];
    if (state.pendingReopens[record.userId]?.nonce === record.nonce) delete state.pendingReopens[record.userId];
  });
}
async function finishReopen(client, dir, record, options) {
  let context = await loadTicket(client, dir, record, true);
  const intent = context.state.pendingReopens[record.userId];
  if (!intent || intent.nonce !== record.nonce || context.state.active[record.userId] !== record.nonce) throw problem('STATE_INVALID');
  await summary(context.channel, record, context.botId);
  context = await loadTicket(client, dir, record, true);
  if (context.closed) await context.channel.permissionOverwrites.edit(record.userId, {
    SendMessages: true, AttachFiles: true, CreatePublicThreads: false, CreatePrivateThreads: false, SendMessagesInThreads: false,
  }, { type: OverwriteType.Member, reason: 'Support ticket reopened by its opener or a server administrator' });
  if ((await loadTicket(client, dir, record, true)).closed) throw problem('SUPPORT_CHANNEL_CONFLICT');
  appendSupportEvent(record, { id: 'i:' + intent.interactionId, kind: 'reopened', actorId: intent.actorId, at: now(options), text: '' });
  await saveRecord(dir, record);
  await render(client, dir, record, context.channel, options, 'open');
  record.status = 'open'; await saveRecord(dir, record);
  await updateState(client, dir, state => {
    if (state.pendingReopens[record.userId]?.interactionId === intent.interactionId) delete state.pendingReopens[record.userId];
  });
}
async function resumeLocked(client, dir, record, options) {
  const { state } = await bound(client, dir);
  const intent = state.pendingReopens[record.userId];
  if (intent?.nonce === record.nonce) {
    if (record.status === 'closed') {
      record.status = 'reopening'; record.lastActorId = intent.actorId; record.lastActionId = intent.interactionId; record.revision++; await saveRecord(dir, record);
    } else if (record.status === 'open') {
      await updateState(client, dir, current => { if (current.pendingReopens[record.userId]?.interactionId === intent.interactionId) delete current.pendingReopens[record.userId]; });
    } else if (record.status !== 'reopening') throw problem('STATE_INVALID');
  }
  if (record.status !== 'closed' && state.active[record.userId] !== record.nonce) throw problem('STATE_INVALID');
  if (record.status === 'preparing') {
    const channel = await ensureTicket(client, dir, record);
    await render(client, dir, record, channel, options, 'open');
    record.status = 'open'; await saveRecord(dir, record);
  } else if (record.status === 'closing') await finishClose(client, dir, record, options);
  else if (record.status === 'reopening') await finishReopen(client, dir, record, options);
  else if (record.status === 'closed') await updateState(client, dir, current => {
    if (current.active[record.userId] === record.nonce) delete current.active[record.userId];
  });
  else if (record.renderedRevision !== record.revision || record.workflow?.uiVersion !== SUPPORT_TICKET_UI_VERSION) {
    const context = await loadTicket(client, dir, record); await render(client, dir, record, context.channel, options);
  }
  return record;
}
async function resume(client, dir, id, options) {
  return lock(ticketLock(dir, id), async () => {
    const { state } = await bound(client, dir);
    return resumeLocked(client, dir, await readRecord(dir, id, state), options);
  });
}
async function migrateTickets(client, dir, options) {
  const { state } = await bound(client, dir);
  let names;
  try { names = await fs.readdir(path.join(dir, 'support-desk', 'tickets')); }
  catch (error) { if (error.code === 'ENOENT') return; throw problem('STATE_INVALID'); }
  if (names.length > 10020) throw problem('STATE_INVALID');
  const ids = names.filter(name => /^[a-f0-9]{24}\.json$/.test(name)).map(name => name.slice(0, -5)).sort();
  const ordered = [...ids.filter(id => !state.migrationAfter || id > state.migrationAfter), ...ids.filter(id => state.migrationAfter && id <= state.migrationAfter)];
  let attempts = 0; let firstError;
  for (const id of ordered.slice(0, 30)) {
    if (attempts >= 3) break;
    try {
      await lock(ticketLock(dir, id), async () => {
        const context = await bound(client, dir); const record = await readRecord(dir, id, context.state);
        if (!['open', 'closed'].includes(record.status) || record.workflow?.uiVersion === SUPPORT_TICKET_UI_VERSION) return;
        attempts++;
        const target = await loadTicket(client, dir, record, true);
        if (target.closed !== (record.status === 'closed')) throw problem('SUPPORT_CHANNEL_CONFLICT');
        await summary(target.channel, record, target.botId);
        await render(client, dir, record, target.channel, options);
      });
    } catch (error) { firstError ||= error; }
    await updateState(client, dir, current => { current.migrationAfter = id; });
  }
  if (firstError) throw firstError;
}
async function provisionSupportDesk(client, options = {}) {
  const dir = dataDirectory(options);
  return lock(dir + ':support-provision', async () => {
    const result = { status: 'pending', version: VERSION, created: false, updated: false };
    try {
      const base = await loadLayout(client, dir);
      options = { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, base.guild) };
      try {
        const prior = await readJson(indexPath(dir), 4 * 1024 * 1024);
        if (prior) await bound(client, dir); else await noOrphans(dir);
        const panel = await ensurePublicPanel(client, { ...options, dataDir: dir, feature: 'support-desk-panel', channelKey: 'support',
          version: SUPPORT_PANEL_VERSION, payload: buildSupportPanel(options), expectedIds: PANEL_IDS,
          legacyExpectedIds: [LEGACY_PANEL_IDS, ORIGINAL_PANEL_IDS] });
        Object.assign(result, panel, { status: 'pending' });
        await lock(dir + ':support-state', async () => {
          const saved = await readJson(indexPath(dir), 4 * 1024 * 1024);
          if (saved) {
            validateState(saved);
            if (saved.guildId !== panel.guildId || saved.channelId !== panel.channelId || saved.messageId !== panel.messageId) throw problem('GUILD_BINDING_CONFLICT');
          } else {
            await noOrphans(dir);
            await writeJson(indexPath(dir), { schema: 1, version: VERSION, guildId: panel.guildId, channelId: panel.channelId,
              messageId: panel.messageId, categoryId: null, categoryAttempted: false, active: {}, latest: {}, forms: {}, pendingReopens: {}, scanAfter: null, ticketCount: 0 });
          }
        });
      } catch (error) { result.code = safeCode(error, EXTRA_CODES); }
      // Reuse the same, already saved #support destination for the combined
      // portal on the existing applications message. Bind only the exact
      // bot-owned application message from the applications index AND the
      // published panel receipt. Never guess by channel name or repost.
      try {
        const [applications, appPanel] = await Promise.all([
          readJson(path.join(dir, 'applications.json'), 4 * 1024 * 1024),
          readJson(path.join(dir, 'applications-panel.json'), 32768),
        ]);
        if (applications && appPanel) await updateState(client, dir, state => {
          if (applications.schema === 1 && applications.guildId === state.guildId &&
              applications.channelId === state.channelId && snowflake(applications.messageId) &&
              appPanel.schema === 1 && appPanel.guildId === state.guildId &&
              appPanel.channelId === state.channelId && appPanel.messageId === applications.messageId) {
            state.portalMessageId = applications.messageId;
          }
        });
      } catch {
        // The standalone Support Desk remains usable independently if
        // the applications panel receipt is missing or unavailable.
      }
      const { state } = await bound(client, dir);
      result.guildId = state.guildId;
      const ids = [...new Set(Object.values(state.active))].sort();
      const ordered = [...ids.filter(id => !state.scanAfter || id > state.scanAfter), ...ids.filter(id => state.scanAfter && id <= state.scanAfter)];
      for (const id of ordered.slice(0, 5)) {
        try { await resume(client, dir, id, options); }
        catch (error) { result.code ||= safeCode(error, EXTRA_CODES); }
        await updateState(client, dir, current => { current.scanAfter = id; });
      }
      try { await migrateTickets(client, dir, options); }
      catch (error) { result.code ||= safeCode(error, EXTRA_CODES); }
      await updateState(client, dir, current => {
        for (const forms of [current.forms, current.aiForms || {}, current.actionForms || {}, current.historyViews || {}]) {
          for (const [userId, form] of Object.entries(forms)) if (form.expiresAt <= now(options)) delete forms[userId];
        }
      });
      if (!result.code) result.status = 'complete';
    } catch (error) { result.code ||= safeCode(error, EXTRA_CODES); }
    await writeJson(path.join(dir, 'support-desk-status.json'), { ...result, updatedAt: new Date(now(options)).toISOString() }).catch(() => {});
    return result;
  });
}
async function answer(interaction, value, channelId) {
  const payload = typeof value === 'string' ? buildSupportStatus(value, channelId) : value;
  if (interaction.deferred) { payload.flags = MessageFlags.IsComponentsV2; await interaction.editReply(payload); }
  else await interaction.reply(payload);
}
async function openForm(interaction, dir, options) {
  const kind = interaction.values?.[0];
  if (interaction.values?.length !== 1 || !Object.hasOwn(AREAS, kind) ||
      AREAS[kind].group !== (interaction.customId === IDS.ingame ? 'ingame' : interaction.customId === IDS.team ? 'team' : 'support')) throw problem('SUPPORT_FORM_INVALID');
  let form; let current;
  await updateState(interaction.client, dir, async (state, context) => {
    publicSource(interaction, context);
    if (state.active[interaction.user.id]) {
      current = await readRecord(dir, state.active[interaction.user.id], state);
      if (current.userId !== interaction.user.id) throw problem('STATE_INVALID');
      return;
    }
    for (const [userId, saved] of Object.entries(state.forms)) if (saved.expiresAt <= now(options)) delete state.forms[userId];
    if (Object.keys(state.forms).length >= 500 && !state.forms[interaction.user.id]) throw problem('SUPPORT_CAPACITY');
    form = { nonce: randomNonce(), kind, userId: interaction.user.id, guildId: state.guildId, channelId: state.channelId,
      messageId: interaction.message.id, expiresAt: now(options) + FORM_TTL };
    state.forms[interaction.user.id] = form;
  });
  return { form, current };
}
function submittedFields(interaction) {
  const result = {};
  for (const [key, limit] of Object.entries(LIMITS)) {
    const value = interaction.fields.getTextInputValue(key);
    if (typeof value !== 'string' || value.length > limit || (key !== 'username' && !value.trim())) throw problem('SUPPORT_FORM_INVALID');
    result[key] = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '').trim();
    if (key !== 'username' && !result[key]) throw problem('SUPPORT_FORM_INVALID');
  }
  return result;
}
async function openAiForm(interaction, dir, ticketId, options) {
  let form;
  await updateState(interaction.client, dir, async (state, context) => {
    if (ticketId) {
      const record = await readRecord(dir, ticketId, state);
      privateSource(interaction, record, context.botId);
      if (record.status !== 'open') throw problem('SUPPORT_BUSY');
      const assertAccess = await authorizeTicket(interaction, context, record, false, true);
      assertAccess();
    } else publicSource(interaction, context);
    if (!state.aiForms) state.aiForms = {};
    for (const [userId, prior] of Object.entries(state.aiForms)) if (prior.expiresAt <= now(options)) delete state.aiForms[userId];
    if (Object.keys(state.aiForms).length >= 500 && !state.aiForms[interaction.user.id]) throw problem('SUPPORT_CAPACITY');
    form = { nonce: randomNonce(), userId: interaction.user.id, guildId: state.guildId,
      channelId: interaction.channelId, messageId: interaction.message.id, ticketNonce: ticketId || null,
      expiresAt: now(options) + FORM_TTL };
    state.aiForms[interaction.user.id] = form;
  });
  return form;
}
async function submitAiForm(interaction, dir, id, options) {
  const raw = interaction.fields?.getTextInputValue?.('question');
  const question = sanitizedQuestion(raw);
  if (!question) throw problem('AI_INVALID');
  // Consume the one-time authorization before any API call; only the question
  // typed into the explicit AI modal is transmitted outside Discord.
  await updateState(interaction.client, dir, async (state, context) => {
    const form = state.aiForms?.[interaction.user.id];
    if (!form || form.nonce !== id || form.guildId !== interaction.guildId ||
        form.expiresAt <= now(options) || !snowflake(form.messageId)) throw problem('SUPPORT_FORM_EXPIRED');
    if (form.ticketNonce) {
      const record = await readRecord(dir, form.ticketNonce, state);
      if (record.channelId !== form.channelId || record.messageId !== form.messageId ||
          record.status !== 'open') throw problem('SUPPORT_FORM_EXPIRED');
      const assertAccess = await authorizeTicket(interaction, context, record, false, true);
      assertAccess();
    } else if (form.channelId !== state.channelId ||
        ![state.messageId, state.portalMessageId, state.rescueMessageId, state.rescuePreviousMessageId].includes(form.messageId)) {
      throw problem('SUPPORT_FORM_EXPIRED');
    }
    delete state.aiForms[interaction.user.id];
  });
  const reservation = reserveAiRequest(interaction.user.id);
  if (!reservation.release) return answer(interaction, aiNotice({ status: 'unavailable', code: reservation.code }));
  let result;
  try {
    const locale = await getUserLocale(interaction.guildId, interaction.user.id, options);
    result = await askSupportAi(question, { ...options, locale });
    return answer(interaction, aiNotice(result));
  } finally { reservation.release(result); }
}
// Only messages that explicitly @mention this bot inside the original validated
// private ticket request AI answers. No MessageContent intent is required for
// direct mentions. Unmentioned chat, attachments and moderation records stay local.
async function handleSupportAiMention(message, options = {}) {
  const client = message?.client;
  if (!client?.user?.id || !snowflake(message?.guildId) || !snowflake(message?.channelId) ||
      !snowflake(message?.author?.id) || message.author.bot ||
      !message.mentions?.users?.has?.(client.user.id)) return false;
  const prefix = new RegExp('^<@!?' + client.user.id + '>\\s+');
  if (typeof message.content !== 'string' || !prefix.test(message.content)) return false;
  const question = sanitizedQuestion(message.content.replace(prefix, ''));
  if (!question) return false;
  const dir = dataDirectory(options);
  let context; let record;
  try {
    context = await bound(client, dir);
    const id = context.state.active[message.author.id];
    if (!id) return false;
    record = await readRecord(dir, id, context.state);
    if (record.userId !== message.author.id || record.channelId !== message.channelId ||
        record.guildId !== message.guildId || record.status !== 'open' || !record.messageId) return false;
    const source = await inspectTicketSurface(context, record, false, true);
    await summary(source.channel, record, context.botId);
    source.assertCurrent();
  } catch { return false; }
  const reservation = reserveAiRequest(message.author.id);
  if (!reservation.release) return false;
  let result;
  try {
    const locale = await getUserLocale(message.guildId, message.author.id, options);
    result = await askSupportAi(question, { ...options, locale });
    if (result.code === 'AI_NOT_CONFIGURED') return false;
    // The channel may be closed or changed during the network call. Never
    // post into an unverified destination.
    const current = await bound(client, dir);
    const latest = await readRecord(dir, record.nonce, current.state);
    if (latest.status !== 'open' || latest.channelId !== record.channelId ||
        current.state.active[message.author.id] !== record.nonce) return false;
    const source = await inspectTicketSurface(current, latest, false, true);
    await summary(source.channel, latest, current.botId);
    source.assertCurrent();
    await message.reply({ content: aiNotice(result).slice(0, 1800),
      allowedMentions: { parse: [], repliedUser: false } });
    return true;
  } catch { return false; }
  finally { reservation.release(result); }
}

async function submit(interaction, dir, id, options) {
  const fields = submittedFields(interaction);
  await updateState(interaction.client, dir, async (state, context) => {
    publicSource(interaction, context);
    const form = state.forms[interaction.user.id];
    if (!form || form.nonce !== id || form.messageId !== interaction.message?.id) throw problem('SUPPORT_FORM_INVALID');
    if (form.expiresAt <= now(options)) throw problem('SUPPORT_FORM_EXPIRED');
    if (state.active[interaction.user.id]) throw problem('SUPPORT_LIMIT');
    if (Object.keys(state.active).length >= 500 || state.ticketCount >= 10000 || (!state.latest[interaction.user.id] && Object.keys(state.latest).length >= 10000)) throw problem('SUPPORT_CAPACITY');
    const existing = await readJson(recordPath(dir, id), SUPPORT_RECORD_MAX_BYTES);
    if (existing) {
      const record = validateRecord(existing, id, state);
      if (record.userId !== interaction.user.id || record.kind !== form.kind || record.status !== 'preparing' ||
          Object.keys(fields).some(key => record[key] !== fields[key])) throw problem('SUPPORT_FORM_INVALID');
    } else await saveRecord(dir, { schema: 1, version: VERSION, nonce: id, guildId: state.guildId, sourceChannelId: state.channelId,
      sourceMessageId: state.messageId, userId: interaction.user.id, kind: form.kind, ...fields, createdAt: now(options),
      status: 'preparing', channelId: null, messageId: null, channelAttempted: false, messageAttempted: false,
      assigneeId: null, lastActorId: null, lastActionId: null, revision: 0, renderedRevision: null,
      workflow: newSupportWorkflow(now(options)) });
    state.active[interaction.user.id] = id; state.latest[interaction.user.id] = id; state.ticketCount++; delete state.forms[interaction.user.id];
  });
  const record = await resume(interaction.client, dir, id, options);
  await answer(interaction, 'Your private support ticket is ready. Add screenshots or files directly in this channel if they help explain your request.', record.channelId);
}
async function change(interaction, dir, id, action, options, acknowledgement) {
  return lock(ticketLock(dir, id), async () => {
    const ack = await acknowledgement; if (ack) throw ack;
    let context = await bound(interaction.client, dir);
    options = { ...options, locale: await getUserLocale(interaction.guildId, interaction.user.id, options),
      emojiIds: options.emojiIds ?? await readEmojiIds(dir, context.guild) };
    let record = await readRecord(dir, id, context.state);
    privateSource(interaction, record, context.botId);
    // Finish a durable transition before accepting its successor. This also
    // settles a completed reopen reservation before a quick subsequent close.
    if (context.state.pendingReopens[record.userId]?.nonce === id || ['closing', 'reopening'].includes(record.status)) {
      record = await resumeLocked(interaction.client, dir, record, options);
      context = await bound(interaction.client, dir);
    }
    if (record.lastActionId && BigInt(interaction.id) <= BigInt(record.lastActionId)) {
      await authorizeTicket(interaction, context, record, ['claim', 'release'].includes(action));
      await answer(interaction, 'That ticket action was already handled.', record.channelId); return;
    }
    const target = await loadTicket(interaction.client, dir, record, true);
    await summary(target.channel, record, target.botId);
    const assertAccess = await authorizeTicket(interaction, target, record, ['claim', 'release'].includes(action));
    ensureSupportWorkflow(record, now(options));
    if (action === 'reopen') {
      if (record.status !== 'closed' || !target.closed) throw problem('SUPPORT_BUSY');
      assertSupportHistoryCapacity(record, 'reopened');
      await updateState(interaction.client, dir, state => {
        assertAccess();
        if (state.active[record.userId] && state.active[record.userId] !== id) throw problem('SUPPORT_LIMIT');
        if (!state.active[record.userId] && Object.keys(state.active).length >= 500) throw problem('SUPPORT_CAPACITY');
        state.active[record.userId] = id; state.latest[record.userId] = id;
        state.pendingReopens[record.userId] = { nonce: id, actorId: interaction.user.id, interactionId: interaction.id, at: now(options) };
      });
      record.status = 'reopening';
    } else {
      assertAccess();
      if (record.status !== 'open' || target.closed || context.state.active[record.userId] !== id) throw problem('SUPPORT_BUSY');
      if (action === 'claim') {
        if (record.assigneeId && record.assigneeId !== interaction.user.id) throw problem('SUPPORT_CLAIM_CONFLICT');
        if (record.assigneeId !== interaction.user.id) appendSupportEvent(record,
          { id: 'i:' + interaction.id, kind: 'claimed', actorId: interaction.user.id, at: now(options), text: '' });
        record.assigneeId = interaction.user.id;
      } else if (action === 'release') {
        if (record.assigneeId !== interaction.user.id) throw problem('SUPPORT_CLAIM_CONFLICT');
        appendSupportEvent(record, { id: 'i:' + interaction.id, kind: 'released', actorId: interaction.user.id, at: now(options), text: '' });
        record.assigneeId = null;
      } else {
        assertSupportHistoryCapacity(record, 'closed');
        // Check a complete projected transition before saving even its intent.
        // Unexpected record overhead must leave an open ticket unchanged.
        assertSupportCloseBudget({ ...record, status: 'closing', lastActorId: interaction.user.id,
          lastActionId: interaction.id, revision: record.revision + 1 }, now(options));
        record.status = 'closing';
      }
    }
    record.lastActorId = interaction.user.id; record.lastActionId = interaction.id; record.revision++; await saveRecord(dir, record);
    await resumeLocked(interaction.client, dir, record, options);
    await answer(interaction, { claim: 'This ticket is assigned to you.', release: 'Your claim has been released.',
      close: 'The ticket is archived and read-only. Its messages and files remain in this channel.',
      reopen: 'The same private ticket has reopened. You can continue the conversation here.' }[action], record.channelId);
  });
}
function actionForm(state, interaction, id, options) {
  const form = state.actionForms?.[interaction.user.id];
  if (!form || form.nonce !== id || form.userId !== interaction.user.id || form.guildId !== interaction.guildId ||
      form.channelId !== interaction.channelId || form.messageId !== interaction.message?.id) throw problem('SUPPORT_FORM_INVALID');
  if (form.expiresAt <= now(options)) throw problem('SUPPORT_FORM_EXPIRED');
  return form;
}
async function openActionForm(interaction, dir, id, action, options) {
  let form;
  await updateState(interaction.client, dir, async (state, context) => {
    const record = await readRecord(dir, id, state);
    privateSource(interaction, record, context.botId);
    const staff = isAdmin(interaction, context.guild);
    if (action === 'request_info' ? !staff : interaction.user.id !== record.userId && !staff) throw problem('SUPPORT_FORBIDDEN');
    if (record.status !== 'open' || state.active[record.userId] !== id) throw problem('SUPPORT_BUSY');
    assertSupportHistoryCapacity(record, action);
    state.actionForms ||= {};
    for (const [userId, saved] of Object.entries(state.actionForms)) if (saved.expiresAt <= now(options)) delete state.actionForms[userId];
    if (Object.keys(state.actionForms).length >= 500 && !state.actionForms[interaction.user.id]) throw problem('SUPPORT_CAPACITY');
    form = { nonce: randomNonce(), ticketNonce: id, action, userId: interaction.user.id, guildId: record.guildId,
      channelId: record.channelId, messageId: record.messageId, expiresAt: now(options) + FORM_TTL };
    state.actionForms[interaction.user.id] = form;
  });
  return form;
}
async function submitActionForm(interaction, dir, id, options) {
  const initial = await bound(interaction.client, dir);
  const initialForm = actionForm(initial.state, interaction, id, options);
  const text = normalizeSupportNote(interaction.fields.getTextInputValue('note'));
  await lock(ticketLock(dir, initialForm.ticketNonce), async () => {
    const context = await bound(interaction.client, dir);
    const form = actionForm(context.state, interaction, id, options);
    if (form.ticketNonce !== initialForm.ticketNonce || form.action !== initialForm.action) throw problem('SUPPORT_FORM_INVALID');
    const record = await readRecord(dir, form.ticketNonce, context.state);
    privateSource(interaction, record, context.botId);
    if (record.status !== 'open' || context.state.active[record.userId] !== record.nonce) throw problem('SUPPORT_BUSY');
    const target = await loadTicket(interaction.client, dir, record);
    await summary(target.channel, record, target.botId);
    const assertAccess = await authorizeTicket(interaction, target, record, form.action === 'request_info');
    await updateState(interaction.client, dir, async state => {
      const current = actionForm(state, interaction, id, options);
      if (current.ticketNonce !== record.nonce || current.action !== form.action) throw problem('SUPPORT_FORM_INVALID');
      assertAccess();
      appendSupportEvent(record, { id: 'f:' + id, kind: form.action, actorId: interaction.user.id, at: now(options), text });
      // The note is durable before consuming the nonce. Its event ID makes a
      // retry safe if the following index write fails or the process stops.
      await saveRecord(dir, record);
      delete state.actionForms[interaction.user.id];
    });
    options = { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, context.guild) };
    await render(interaction.client, dir, record, target.channel, options);
    await answer(interaction, form.action === 'request_info'
      ? 'Your question is saved. The member can reply with Add Details; the full exchange appears in Ticket History.'
      : 'Your details are saved in this ticket’s activity. You can add screenshots or files directly in the private channel.', record.channelId);
  });
}
function historyView(state, interaction, id, options) {
  const view = state.historyViews?.[interaction.user.id];
  if (!view || view.nonce !== id || view.userId !== interaction.user.id || view.guildId !== interaction.guildId ||
      view.channelId !== interaction.channelId || !view.messageId || view.messageId !== interaction.message?.id ||
      view.expiresAt <= now(options) || !isOwnedInteractionReply(interaction.message, interaction.client.user.id, historyIds(id))) throw problem('SUPPORT_VIEW_INVALID');
  return view;
}
async function openHistory(interaction, dir, id, options, acknowledgement) {
  return lock(ticketLock(dir, id), async () => {
    const ack = await acknowledgement; if (ack) throw ack;
    const context = await bound(interaction.client, dir);
    const record = await readRecord(dir, id, context.state);
    privateSource(interaction, record, context.botId);
    if (!['open', 'closed'].includes(record.status)) throw problem('SUPPORT_BUSY');
    const target = await loadTicket(interaction.client, dir, record, true, true);
    if (target.closed !== (record.status === 'closed')) throw problem('SUPPORT_CHANNEL_CONFLICT');
    await summary(target.channel, record, target.botId);
    const assertAccess = await authorizeTicket(interaction, target, record, false, true);
    const legacy = record.workflow === undefined;
    const workflow = ensureSupportWorkflow(record, now(options));
    if (legacy) await saveRecord(dir, record);
    const view = await updateState(interaction.client, dir, state => {
      assertAccess();
      state.historyViews ||= {};
      for (const [userId, saved] of Object.entries(state.historyViews)) if (saved.expiresAt <= now(options)) delete state.historyViews[userId];
      if (Object.keys(state.historyViews).length >= 500 && !state.historyViews[interaction.user.id]) throw problem('SUPPORT_CAPACITY');
      const createdAt = now(options);
      const value = { nonce: randomNonce(), ticketNonce: id, userId: interaction.user.id, guildId: record.guildId,
        channelId: record.channelId, sourceMessageId: record.messageId, messageId: null, createdAt, expiresAt: createdAt + FORM_TTL,
        page: 0, renderedPage: null, entryCount: workflow.history.length, lastActionId: null };
      state.historyViews[interaction.user.id] = value;
      return value;
    });
    options = { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, context.guild) };
    const payload = buildSupportHistory(record, view, options); payload.flags = MessageFlags.IsComponentsV2;
    assertAccess();
    options.onHistoryEdit?.();
    const reply = await interaction.editReply(payload);
    if (!isOwnedInteractionReply(reply, context.botId, historyIds(view.nonce)) || reply.channelId !== record.channelId ||
        (reply.guildId != null && reply.guildId !== record.guildId)) throw problem('SUPPORT_VIEW_INVALID');
    await updateState(interaction.client, dir, state => {
      const current = state.historyViews?.[interaction.user.id];
      if (current?.nonce !== view.nonce) throw problem('SUPPORT_VIEW_INVALID');
      current.messageId = reply.id; current.renderedPage = view.page;
    });
  });
}
async function navigateHistory(interaction, dir, id, action, options, acknowledgement) {
  return lock(dir + ':support-history:' + id, async () => {
    const ack = await acknowledgement; if (ack) throw ack;
    const initial = await bound(interaction.client, dir);
    const initialView = historyView(initial.state, interaction, id, options);
    return lock(ticketLock(dir, initialView.ticketNonce), async () => {
      const context = await bound(interaction.client, dir);
      let view = historyView(context.state, interaction, id, options);
      if (view.ticketNonce !== initialView.ticketNonce) throw problem('SUPPORT_VIEW_INVALID');
      const record = await readRecord(dir, view.ticketNonce, context.state);
      if (record.guildId !== view.guildId || record.channelId !== view.channelId || record.messageId !== view.sourceMessageId) throw problem('SUPPORT_VIEW_INVALID');
      if (!['open', 'closed'].includes(record.status)) throw problem('SUPPORT_BUSY');
      const target = await loadTicket(interaction.client, dir, record, true, true);
      if (target.closed !== (record.status === 'closed')) throw problem('SUPPORT_CHANNEL_CONFLICT');
      await summary(target.channel, record, target.botId);
      const assertAccess = await authorizeTicket(interaction, target, record, false, true);
      if (view.entryCount > (record.workflow?.history.length || 0)) throw problem('STATE_INVALID');
      view = await updateState(interaction.client, dir, state => {
        const current = historyView(state, interaction, id, options);
        if (current.ticketNonce !== record.nonce || current.sourceMessageId !== record.messageId ||
            current.entryCount !== view.entryCount || current.createdAt !== view.createdAt || current.expiresAt !== view.expiresAt) throw problem('SUPPORT_VIEW_INVALID');
        assertAccess();
        if (!current.lastActionId || BigInt(interaction.id) > BigInt(current.lastActionId)) {
          // A lost response or a legacy view has no confirmed target page.
          // Repair that page once instead of advancing and skipping a note.
          if (current.page === current.renderedPage) current.page = action === 'first' ? 0 : action === 'last' ? current.entryCount
            : action === 'next' ? Math.min(current.page + 1, current.entryCount) : Math.max(current.page - 1, 0);
          current.lastActionId = interaction.id;
        }
        return current;
      });
      options = { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, context.guild) };
      const payload = buildSupportHistory(record, view, options); payload.flags = MessageFlags.IsComponentsV2;
      assertAccess();
      options.onHistoryEdit?.();
      await interaction.editReply(payload);
      await updateState(interaction.client, dir, state => {
        const current = historyView(state, interaction, id, options);
        if (current.ticketNonce !== record.nonce || current.page !== view.page || current.lastActionId !== view.lastActionId) throw problem('SUPPORT_VIEW_INVALID');
        current.renderedPage = view.page;
      });
    });
  });
}
async function discoverTicket(interaction, dir, id) {
  return lock(ticketLock(dir, id), async () => {
    const context = await bound(interaction.client, dir);
    const record = await readRecord(dir, id, context.state);
    if (record.userId !== interaction.user.id) throw problem('STATE_INVALID');
    if (!record.channelId || !record.messageId) return {
      text: 'Your support ticket is saved and its private channel is still being prepared. Use My Ticket again shortly.',
    };
    try {
      const [category, initial] = await Promise.all([
        context.guild.channels.fetch(context.state.categoryId, { force: true }),
        context.guild.channels.fetch(record.channelId, { force: true }),
      ]);
      if (!category || !initial) throw problem('SAVED_CHANNEL_UNAVAILABLE');
      if (category.id !== context.state.categoryId || initial.id !== record.channelId) throw problem('SUPPORT_CHANNEL_CONFLICT');
      privateChannel(category, context, undefined, false, true);
      const validate = channel => {
        if (!channel) throw problem('SAVED_CHANNEL_UNAVAILABLE');
        if (channel.id !== record.channelId) throw problem('SUPPORT_CHANNEL_CONFLICT');
        try { return ticketChannel(channel, record, context, record.status === 'closed', true); }
        catch (error) {
          if (!['closing', 'reopening'].includes(record.status) || error.code !== 'SUPPORT_CHANNEL_CONFLICT') throw error;
          return ticketChannel(channel, record, context, true, true);
        }
      };
      validate(initial);
      await summary(initial, record, context.botId);
      // The message read may outlive the first overwrite snapshot. A changed
      // private channel must not be offered as a verified destination.
      validate(await context.guild.channels.fetch(record.channelId, { force: true }));
      const status = record.status === 'open' ? (record.workflow?.stage === 'waiting_on_member' ? 'Waiting for member' : 'Waiting for team')
        : ({ preparing: 'Preparing your private channel', closing: 'Closing', closed: 'Closed', reopening: 'Reopening' })[record.status];
      const archiveHelp = record.status !== 'closed' ? '' : (record.workflow?.history.length || 0) >= SUPPORT_HISTORY_LIMIT - 1
        ? '\nThis archive has reached its activity limit. Ticket History remains available; open a new support ticket for further help.'
        : '\nUse Reopen in the ticket to continue, provided you have no other active support ticket.';
      return { text: '**Your support ticket**\nArea: ' + AREAS[record.kind].label + '\nStatus: ' + status + archiveHelp,
        channelId: record.channelId, active: record.status !== 'closed' };
    } catch (error) {
      const code = safeCode(error, EXTRA_CODES);
      const text = code === 'SAVED_CHANNEL_UNAVAILABLE' || Number(error?.code) === 10003
        ? 'Your saved support channel is no longer available. Your ticket record is preserved. Ask a server administrator to check it.'
        : code === 'MESSAGE_UNAVAILABLE' ? 'The original support ticket message is no longer available. Your ticket record is preserved. Ask a server administrator to check it.'
          : ['SUPPORT_CHANNEL_CONFLICT', 'MESSAGE_CONFLICT'].includes(code)
            ? 'Your ticket’s original private channel or message has changed and could not be verified. Your record is preserved. Ask a server administrator to check its privacy and original message.'
            : 'Your saved support ticket could not be checked right now. No ticket was changed. Try My Ticket again shortly, or ask a server administrator for help.';
      return { text };
    }
  });
}
async function mine(interaction, dir, alreadyActive = false) {
  const context = await bound(interaction.client, dir); publicSource(interaction, context);
  const id = context.state.active[interaction.user.id] || context.state.latest[interaction.user.id];
  if (!id) { await answer(interaction, 'You have not opened a support ticket yet. Choose an area from the Support Desk menu.'); return; }
  const result = await discoverTicket(interaction, dir, id);
  await answer(interaction, (alreadyActive && result.active ? 'You already have an active support ticket.\n\n' : '') + result.text, result.channelId);
}
function route(interaction) {
  const id = interaction?.customId;
  if (typeof id !== 'string') return null;
  if (interaction.isStringSelectMenu?.() && [IDS.select, IDS.ingame, IDS.team].includes(id)) return { action: 'select', panel: true };
  if (interaction.isButton?.() && [IDS.mine, IDS.help, IDS.ai].includes(id))
    return { action: id === IDS.mine ? 'mine' : id === IDS.help ? 'help' : 'ai', panel: true };
  if (interaction.isButton?.() && id.startsWith(IDS.aiTicket) && nonce(id.slice(IDS.aiTicket.length)))
    return { action: 'ai_ticket', id: id.slice(IDS.aiTicket.length), panel: false };
  if (interaction.isModalSubmit?.() && id.startsWith(IDS.aiSend) && nonce(id.slice(IDS.aiSend.length)))
    return { action: 'ai_send', id: id.slice(IDS.aiSend.length), aiForm: true };
  for (const action of ['submit', 'note', 'claim', 'release', 'close', 'reopen', 'info', 'details', 'history', 'first', 'previous', 'next', 'last']) {
    if ((['submit', 'note'].includes(action) ? interaction.isModalSubmit?.() : interaction.isButton?.()) &&
        id.startsWith(IDS[action]) && nonce(id.slice(IDS[action].length))) {
      return { action, id: id.slice(IDS[action].length), panel: action === 'submit',
        view: ['first', 'previous', 'next', 'last'].includes(action) };
    }
  }
  return null;
}
async function handleSupportInteraction(interaction, options = {}) {
  const selected = route(interaction);
  if (!selected || ![interaction.id, interaction.guildId, interaction.channelId, interaction.user?.id, interaction.client?.user?.id].every(snowflake) ||
      interaction.deferred || interaction.replied || interaction.user.bot) return false;
  const botId = interaction.client.user.id;
  if (selected.aiForm ? false : selected.panel ? !(panelOwned(interaction.message, botId) || portalOwned(interaction.message, botId))
    : selected.view ? !isOwnedInteractionReply(interaction.message, botId, historyIds(selected.id))
      : selected.action === 'note' ? !snowflake(interaction.message?.id) || interaction.message.author?.id !== botId || interaction.message.webhookId || interaction.message.webhook_id
        : !ownedTicket(interaction.message, botId, selected.id)) return false;
  let acknowledgementStarted = false;
  let acknowledgementConfirmed = false;
  let historyEditStarted = false;
  try {
    const dir = dataDirectory(options);
    if (selected.action === 'ai' || selected.action === 'ai_ticket') {
      const form = await openAiForm(interaction, dir, selected.action === 'ai_ticket' ? selected.id : null, options);
      acknowledgementStarted = true;
      await interaction.showModal(buildSupportAiModal(form.nonce, await getUserLocale(interaction.guildId, interaction.user.id, options)));
      acknowledgementConfirmed = true;
      return true;
    }
    if (selected.action === 'select') {
      const { form, current } = await openForm(interaction, dir, options);
      acknowledgementStarted = true;
      if (current) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        acknowledgementConfirmed = true;
        await mine(interaction, dir, true);
      } else await interaction.showModal(buildSupportModal({ ...form,
          locale: await getUserLocale(interaction.guildId, interaction.user.id, options) }));
      acknowledgementConfirmed = true;
      return true;
    }
    if (['info', 'details'].includes(selected.action)) {
      const form = await openActionForm(interaction, dir, selected.id, selected.action === 'info' ? 'request_info' : 'add_details', options);
      const modal = buildSupportActionModal(form);
      acknowledgementStarted = true;
      await interaction.showModal(modal);
      acknowledgementConfirmed = true;
      return true;
    }
    acknowledgementStarted = true;
    const acknowledgement = (selected.view ? interaction.deferUpdate() : interaction.deferReply({ flags: MessageFlags.Ephemeral })).then(() => {
      acknowledgementConfirmed = true; return null;
    }, error => error);
    if (selected.view) {
      await navigateHistory(interaction, dir, selected.id, selected.action,
        { ...options, onHistoryEdit: () => { historyEditStarted = true; } }, acknowledgement); return true;
    }
    if (selected.action === 'history') {
      await openHistory(interaction, dir, selected.id,
        { ...options, onHistoryEdit: () => { historyEditStarted = true; } }, acknowledgement); return true;
    }
    if (selected.action === 'note') {
      const ack = await acknowledgement; if (ack) throw ack;
      await submitActionForm(interaction, dir, selected.id, options); return true;
    }
    if (selected.action === 'ai_send') {
      const ack = await acknowledgement; if (ack) throw ack;
      await submitAiForm(interaction, dir, selected.id, options); return true;
    }
    if (!selected.panel) {
      // Queue mutation order immediately; initial ACKs run independently.
      await change(interaction, dir, selected.id, selected.action, options, acknowledgement); return true;
    }
    const ack = await acknowledgement; if (ack) throw ack;
    const context = await bound(interaction.client, dir);
    options = { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, context.guild) };
    publicSource(interaction, context);
    if (selected.action === 'submit') await submit(interaction, dir, selected.id, options);
    else if (selected.action === 'mine') await mine(interaction, dir);
    else await answer(interaction, buildSupportHelp({ ...options, channels: context.layout.channelIds }));
  } catch (error) {
    // A lost initial ACK may already have reached Discord. Do not send a
    // second initial response or mutate a ticket without confirmed ACK.
    if ((acknowledgementStarted && !acknowledgementConfirmed) || historyEditStarted || interaction.replied) return true;
    const code = safeCode(error, EXTRA_CODES);
    const wording = code === 'STATE_INVALID' && ['mine', 'select'].includes(selected.action)
      ? 'Your saved support ticket reference could not be verified. No ticket was replaced or reset. Ask a server administrator to check it.'
      : code === 'SUPPORT_LIMIT' ? 'Only one support ticket can be active per person. Use My Ticket and close your current ticket before opening or reopening another.'
      : code === 'SUPPORT_CAPACITY' ? 'The Support Desk has reached its current capacity. Existing tickets are preserved. Please ask a server administrator for help.'
      : code === 'SUPPORT_FORBIDDEN' ? 'Only the ticket opener or an administrator can close or reopen it. Claim controls are for administrators.'
      : code === 'ADMIN_REQUIRED' ? 'Current server administrator access is required for this action. Only the ticket opener or current administrators can access a private ticket.'
      : code === 'ADMIN_STATE_UNCERTAIN' ? 'Current administrator access could not be verified. Please try again; this action was not accepted.'
      : code === 'SUPPORT_CLAIM_CONFLICT' ? 'This ticket is claimed by another administrator, or only its current assignee may release it.'
      : code === 'SUPPORT_HISTORY_LIMIT' ? 'This ticket’s recorded activity is full. You can still view its history and close an open ticket. Open a new support ticket for further updates.'
      : code === 'SUPPORT_RECORD_CAPACITY' ? 'This ticket cannot safely save its final update yet. Its recorded activity is preserved. Please ask the team to check this ticket.'
      : code === 'SUPPORT_VIEW_INVALID' ? 'This private history view expired or could not be verified. Open Ticket History again from the ticket.'
      : ['SUPPORT_FORM_INVALID', 'SUPPORT_FORM_EXPIRED'].includes(code) ? (selected.panel
        ? 'This form is expired, used or no longer matches the original panel. Choose a support area again.'
        : 'This form is expired, used or no longer matches the ticket. Open a fresh form using its current buttons.')
      : code === 'SUPPORT_BUSY' ? 'That action is not available in the ticket’s current state. Its saved transition will be retried automatically.'
      : 'This request could not finish yet. Saved tickets are preserved and checked automatically. Use My Ticket to check progress. (' + code + ')';
    await answer(interaction, wording).catch(() => {});
  }
  return true;
}

module.exports = { provisionSupportDesk, handleSupportInteraction, handleSupportAiMention };

'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { ChannelType, MessageFlags, OverwriteType, PermissionFlagsBits: P } = require('discord.js');
const { dataDirectory, readJson, writeJson, lock, problem, safeCode, snowflake, nonce, object, now, loadLayout,
  isOwnedMessage, fetchOwnedMessage, findOwnedMessage, ensurePublicPanel } = require('./community-core.cjs');
const { readEmojiIds } = require('./community-theme.cjs');
const { SUPPORT_VERSION: VERSION, SUPPORT_IDS: IDS, SUPPORT_AREAS: AREAS, SUPPORT_LIMITS: LIMITS,
  ticketIds, buildSupportPanel, buildSupportModal, buildSupportTicket, buildSupportHelp, buildSupportStatus } = require('./support-content.cjs');

const PANEL_IDS = [IDS.select, IDS.mine, IDS.help];
const FORM_TTL = 15 * 60_000;
const READ = P.ViewChannel | P.ReadMessageHistory;
const WRITE = P.SendMessages | P.AttachFiles;
const THREADS = P.CreatePublicThreads | P.CreatePrivateThreads | P.SendMessagesInThreads;
const BOT = READ | WRITE | P.ManageChannels;
const REQUIRED = [P.ViewChannel, P.ReadMessageHistory, P.SendMessages, P.AttachFiles, P.ManageChannels,
  P.ManageRoles, P.CreatePublicThreads, P.CreatePrivateThreads, P.SendMessagesInThreads];
const EXTRA_CODES = ['SUPPORT_PENDING', 'SUPPORT_LIMIT', 'SUPPORT_CAPACITY', 'SUPPORT_BUSY', 'SUPPORT_FORM_INVALID', 'SUPPORT_FORM_EXPIRED',
  'SUPPORT_FORBIDDEN', 'SUPPORT_CLAIM_CONFLICT', 'SUPPORT_CHANNEL_CONFLICT', 'SUPPORT_CREATE_UNCERTAIN'];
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
      (state.scanAfter !== null && !nonce(state.scanAfter))) throw problem('STATE_INVALID');
  const active = new Set();
  for (const [userId, id] of Object.entries(state.active)) {
    if (!snowflake(userId) || !nonce(id) || active.has(id) || state.latest[userId] !== id) throw problem('STATE_INVALID');
    active.add(id);
  }
  for (const [userId, id] of Object.entries(state.latest)) if (!snowflake(userId) || !nonce(id)) throw problem('STATE_INVALID');
  for (const [userId, form] of Object.entries(state.forms)) {
    if (!snowflake(userId) || !object(form) || form.userId !== userId || !nonce(form.nonce) || !Object.hasOwn(AREAS, form.kind) ||
        form.guildId !== state.guildId || form.channelId !== state.channelId || form.messageId !== state.messageId || !timestamp(form.expiresAt)) throw problem('STATE_INVALID');
  }
  for (const [userId, intent] of Object.entries(state.pendingReopens)) {
    if (!snowflake(userId) || !object(intent) || !nonce(intent.nonce) || state.active[userId] !== intent.nonce ||
        !snowflake(intent.actorId) || !snowflake(intent.interactionId) || !timestamp(intent.at)) throw problem('STATE_INVALID');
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
  return record;
}
async function readRecord(dir, id, state) { return validateRecord(await readJson(recordPath(dir, id), 32768), id, state); }
async function saveRecord(dir, record) { await writeJson(recordPath(dir, record.nonce), record); }
async function noOrphans(dir) {
  let directory;
  try { directory = await fs.opendir(path.join(dir, 'support-desk', 'tickets')); if (await directory.read()) throw problem('STATE_INVALID'); }
  catch (error) { if (error.code !== 'ENOENT') throw problem('STATE_INVALID'); }
  finally { if (directory) await directory.close(); }
}
function isAdmin(interaction, guild) { return interaction.user.id === guild.ownerId || interaction.memberPermissions?.has(P.Administrator) === true; }
function publicSource(interaction, context) {
  if (interaction.guildId !== context.state.guildId || interaction.channelId !== context.state.channelId ||
      interaction.message?.id !== context.state.messageId || !isOwnedMessage(interaction.message, context.botId, PANEL_IDS)) throw problem('SUPPORT_FORM_INVALID');
}
function privateSource(interaction, record, botId) {
  if (interaction.guildId !== record.guildId || interaction.channelId !== record.channelId || interaction.message?.id !== record.messageId ||
      !isOwnedMessage(interaction.message, botId, ticketIds(record.nonce))) throw problem('SUPPORT_FORM_INVALID');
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
function privateChannel(channel, context, userId, closed = false) {
  const expected = overwrites(context.guild.id, context.botId, userId, closed);
  const actual = channel?.permissionOverwrites?.cache;
  if (!channel || channel.guildId !== context.guild.id || channel.type !== (userId ? ChannelType.GuildText : ChannelType.GuildCategory) ||
      !actual || actual.size !== expected.length || channel.permissionsFor(context.guild.roles.everyone)?.has(P.ViewChannel)) throw problem('SUPPORT_CHANNEL_CONFLICT');
  for (const item of expected) {
    const found = actual.get(item.id);
    if (!found || found.type !== item.type || found.allow?.bitfield !== item.allow || found.deny?.bitfield !== item.deny) throw problem('SUPPORT_CHANNEL_CONFLICT');
  }
  if (![P.ViewChannel, P.ReadMessageHistory, P.SendMessages, P.ManageChannels, P.ManageRoles].every(bit => channel.permissionsFor(context.guild.members.me)?.has(bit))) throw problem('MISSING_PERMISSIONS');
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
function ticketChannel(channel, record, context, closed = false) {
  if (!channel || channel.parentId !== context.state.categoryId || channel.topic !== marker(record)) throw problem('SUPPORT_CHANNEL_CONFLICT');
  return privateChannel(channel, context, record.userId, closed);
}
async function loadTicket(client, dir, record, allowClosed = false) {
  const context = await bound(client, dir);
  await permissions(context.guild);
  // The ticket already has an exact private category/channel/topic binding.
  // Removing its original public channel must not strand a saved close or
  // reopen transition, or prevent the opener from archiving this ticket.
  const all = await freshChannels(context, false);
  if (!all.has(context.state.categoryId) || !all.has(record.channelId)) throw problem('SAVED_CHANNEL_UNAVAILABLE');
  privateChannel(all.get(context.state.categoryId), context);
  const channel = all.get(record.channelId);
  let closed = false;
  try { ticketChannel(channel, record, context); }
  catch (error) {
    if (!allowClosed || error.code !== 'SUPPORT_CHANNEL_CONFLICT') throw error;
    ticketChannel(channel, record, context, true); closed = true;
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
  return record.messageId ? fetchOwnedMessage(channel, record.messageId, botId, ticketIds(record.nonce))
    : record.messageAttempted ? findOwnedMessage(channel, botId, ticketIds(record.nonce)) : null;
}
async function render(client, dir, record, channel, options, status = record.status) {
  let message = await summary(channel, record, client.user.id);
  const payload = buildSupportTicket({ ...record, status }, options);
  if (!message) {
    if (record.messageAttempted || record.messageId) throw problem('MESSAGE_CREATE_UNCERTAIN');
    record.messageAttempted = true; await saveRecord(dir, record);
    try { message = await channel.send({ ...payload, nonce: record.nonce, enforceNonce: true }); }
    catch (error) {
      if (rejected(error)) { record.messageAttempted = false; await saveRecord(dir, record); }
      throw error;
    }
    if (!isOwnedMessage(message, client.user.id, ticketIds(record.nonce))) throw problem('MESSAGE_CONFLICT');
    record.messageId = message.id;
  } else {
    if (!record.messageId) { record.messageId = message.id; await saveRecord(dir, record); }
    if (record.renderedRevision !== record.revision || status !== record.status) {
      const edited = await message.edit(payload);
      if (edited?.id !== record.messageId || !isOwnedMessage(edited, client.user.id, ticketIds(record.nonce))) throw problem('MESSAGE_CONFLICT');
    }
  }
  record.renderedRevision = record.revision; await saveRecord(dir, record);
}
async function finishClose(client, dir, record, options) {
  const context = await loadTicket(client, dir, record, true);
  await summary(context.channel, record, context.botId);
  if (!context.closed) await context.channel.permissionOverwrites.edit(record.userId, {
    SendMessages: false, AttachFiles: false, CreatePublicThreads: false, CreatePrivateThreads: false, SendMessagesInThreads: false,
  }, { type: OverwriteType.Member, reason: 'Support ticket closed by its opener or a server administrator' });
  if (!(await loadTicket(client, dir, record, true)).closed) throw problem('SUPPORT_CHANNEL_CONFLICT');
  await render(client, dir, record, context.channel, options, 'closed');
  record.status = 'closed'; await saveRecord(dir, record);
  await updateState(client, dir, state => {
    if (state.active[record.userId] === record.nonce) delete state.active[record.userId];
    if (state.pendingReopens[record.userId]?.nonce === record.nonce) delete state.pendingReopens[record.userId];
  });
}
async function finishReopen(client, dir, record, options) {
  const context = await loadTicket(client, dir, record, true);
  const intent = context.state.pendingReopens[record.userId];
  if (!intent || intent.nonce !== record.nonce || context.state.active[record.userId] !== record.nonce) throw problem('STATE_INVALID');
  await summary(context.channel, record, context.botId);
  if (context.closed) await context.channel.permissionOverwrites.edit(record.userId, {
    SendMessages: true, AttachFiles: true, CreatePublicThreads: false, CreatePrivateThreads: false, SendMessagesInThreads: false,
  }, { type: OverwriteType.Member, reason: 'Support ticket reopened by its opener or a server administrator' });
  if ((await loadTicket(client, dir, record, true)).closed) throw problem('SUPPORT_CHANNEL_CONFLICT');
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
  else if (record.renderedRevision !== record.revision) {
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
          version: VERSION, payload: buildSupportPanel(options), expectedIds: PANEL_IDS });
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
      const { state } = await bound(client, dir);
      result.guildId = state.guildId;
      const ids = [...new Set(Object.values(state.active))].sort();
      const ordered = [...ids.filter(id => !state.scanAfter || id > state.scanAfter), ...ids.filter(id => state.scanAfter && id <= state.scanAfter)];
      for (const id of ordered.slice(0, 5)) {
        try { await resume(client, dir, id, options); }
        catch (error) { result.code ||= safeCode(error, EXTRA_CODES); }
        await updateState(client, dir, current => { current.scanAfter = id; });
      }
      await updateState(client, dir, current => { for (const [userId, form] of Object.entries(current.forms)) if (form.expiresAt <= now(options)) delete current.forms[userId]; });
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
  if (interaction.values?.length !== 1 || !Object.hasOwn(AREAS, kind)) throw problem('SUPPORT_FORM_INVALID');
  let form; let current;
  await updateState(interaction.client, dir, async (state, context) => {
    publicSource(interaction, context);
    if (state.active[interaction.user.id]) { current = await readRecord(dir, state.active[interaction.user.id], state); return; }
    for (const [userId, saved] of Object.entries(state.forms)) if (saved.expiresAt <= now(options)) delete state.forms[userId];
    if (Object.keys(state.forms).length >= 500 && !state.forms[interaction.user.id]) throw problem('SUPPORT_CAPACITY');
    form = { nonce: randomNonce(), kind, userId: interaction.user.id, guildId: state.guildId, channelId: state.channelId,
      messageId: state.messageId, expiresAt: now(options) + FORM_TTL };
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
async function submit(interaction, dir, id, options) {
  const fields = submittedFields(interaction);
  await updateState(interaction.client, dir, async (state, context) => {
    publicSource(interaction, context);
    const form = state.forms[interaction.user.id];
    if (!form || form.nonce !== id || form.messageId !== interaction.message?.id) throw problem('SUPPORT_FORM_INVALID');
    if (form.expiresAt <= now(options)) throw problem('SUPPORT_FORM_EXPIRED');
    if (state.active[interaction.user.id]) throw problem('SUPPORT_LIMIT');
    if (Object.keys(state.active).length >= 500 || state.ticketCount >= 10000 || (!state.latest[interaction.user.id] && Object.keys(state.latest).length >= 10000)) throw problem('SUPPORT_CAPACITY');
    const existing = await readJson(recordPath(dir, id), 32768);
    if (existing) {
      const record = validateRecord(existing, id, state);
      if (record.userId !== interaction.user.id || record.kind !== form.kind || record.status !== 'preparing' ||
          Object.keys(fields).some(key => record[key] !== fields[key])) throw problem('SUPPORT_FORM_INVALID');
    } else await saveRecord(dir, { schema: 1, version: VERSION, nonce: id, guildId: state.guildId, sourceChannelId: state.channelId,
      sourceMessageId: state.messageId, userId: interaction.user.id, kind: form.kind, ...fields, createdAt: now(options),
      status: 'preparing', channelId: null, messageId: null, channelAttempted: false, messageAttempted: false,
      assigneeId: null, lastActorId: null, lastActionId: null, revision: 0, renderedRevision: null });
    state.active[interaction.user.id] = id; state.latest[interaction.user.id] = id; state.ticketCount++; delete state.forms[interaction.user.id];
  });
  const record = await resume(interaction.client, dir, id, options);
  await answer(interaction, 'Your private support ticket is ready. Add screenshots or files directly in this channel if they help explain your request.', record.channelId);
}
async function change(interaction, dir, id, action, options, acknowledgement) {
  return lock(ticketLock(dir, id), async () => {
    const ack = await acknowledgement; if (ack) throw ack;
    let context = await bound(interaction.client, dir);
    options = { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, context.guild) };
    let record = await readRecord(dir, id, context.state);
    privateSource(interaction, record, context.botId);
    const staff = isAdmin(interaction, context.guild);
    if (['claim', 'release'].includes(action) ? !staff : interaction.user.id !== record.userId && !staff) throw problem('SUPPORT_FORBIDDEN');
    if (record.lastActionId && BigInt(interaction.id) <= BigInt(record.lastActionId)) { await answer(interaction, 'That ticket action was already handled.', record.channelId); return; }
    // Finish a durable transition before accepting its successor. This also
    // settles a completed reopen reservation before a quick subsequent close.
    if (context.state.pendingReopens[record.userId]?.nonce === id || ['closing', 'reopening'].includes(record.status)) {
      record = await resumeLocked(interaction.client, dir, record, options);
      context = await bound(interaction.client, dir);
    }
    const target = await loadTicket(interaction.client, dir, record, true);
    await summary(target.channel, record, target.botId);
    if (action === 'reopen') {
      if (record.status !== 'closed' || !target.closed) throw problem('SUPPORT_BUSY');
      await updateState(interaction.client, dir, state => {
        if (state.active[record.userId] && state.active[record.userId] !== id) throw problem('SUPPORT_LIMIT');
        if (!state.active[record.userId] && Object.keys(state.active).length >= 500) throw problem('SUPPORT_CAPACITY');
        state.active[record.userId] = id; state.latest[record.userId] = id;
        state.pendingReopens[record.userId] = { nonce: id, actorId: interaction.user.id, interactionId: interaction.id, at: now(options) };
      });
      record.status = 'reopening';
    } else {
      if (record.status !== 'open' || target.closed || context.state.active[record.userId] !== id) throw problem('SUPPORT_BUSY');
      if (action === 'claim') {
        if (record.assigneeId && record.assigneeId !== interaction.user.id) throw problem('SUPPORT_CLAIM_CONFLICT');
        record.assigneeId = interaction.user.id;
      } else if (action === 'release') {
        if (record.assigneeId !== interaction.user.id) throw problem('SUPPORT_CLAIM_CONFLICT');
        record.assigneeId = null;
      } else record.status = 'closing';
    }
    record.lastActorId = interaction.user.id; record.lastActionId = interaction.id; record.revision++; await saveRecord(dir, record);
    await resumeLocked(interaction.client, dir, record, options);
    await answer(interaction, { claim: 'This ticket is assigned to you.', release: 'Your claim has been released.',
      close: 'The ticket is archived and read-only. Its messages and files remain in this channel.',
      reopen: 'The same private ticket has reopened. You can continue the conversation here.' }[action], record.channelId);
  });
}
async function mine(interaction, dir) {
  const context = await bound(interaction.client, dir); publicSource(interaction, context);
  const id = context.state.active[interaction.user.id] || context.state.latest[interaction.user.id];
  if (!id) { await answer(interaction, 'You have not opened a support ticket yet. Choose an area from the Support Desk menu.'); return; }
  const record = await readRecord(dir, id, context.state);
  if (record.userId !== interaction.user.id) throw problem('STATE_INVALID');
  await answer(interaction, '**Your support ticket**\nArea: ' + AREAS[record.kind].label + '\nStatus: ' + record.status
    + (record.status === 'closed' ? '\nUse Reopen in the ticket to continue, provided you have no other active support ticket.' : ''), record.channelId);
}
function route(interaction) {
  const id = interaction?.customId;
  if (typeof id !== 'string') return null;
  if (interaction.isStringSelectMenu?.() && id === IDS.select) return { action: 'select', panel: true };
  if (interaction.isButton?.() && [IDS.mine, IDS.help].includes(id)) return { action: id === IDS.mine ? 'mine' : 'help', panel: true };
  for (const action of ['submit', 'claim', 'release', 'close', 'reopen']) {
    if ((action === 'submit' ? interaction.isModalSubmit?.() : interaction.isButton?.()) && id.startsWith(IDS[action]) && nonce(id.slice(IDS[action].length))) {
      return { action, id: id.slice(IDS[action].length), panel: action === 'submit' };
    }
  }
  return null;
}
async function handleSupportInteraction(interaction, options = {}) {
  const selected = route(interaction);
  if (!selected || ![interaction.id, interaction.guildId, interaction.channelId, interaction.user?.id, interaction.client?.user?.id].every(snowflake) ||
      interaction.deferred || interaction.replied || interaction.user.bot ||
      !isOwnedMessage(interaction.message, interaction.client.user.id, selected.panel ? PANEL_IDS : ticketIds(selected.id))) return false;
  let acknowledgementStarted = false;
  let acknowledgementConfirmed = false;
  try {
    const dir = dataDirectory(options);
    if (selected.action === 'select') {
      const { form, current } = await openForm(interaction, dir, options);
      acknowledgementStarted = true;
      if (current) await answer(interaction, 'You already have an active support ticket. Continue there so the team has the full context.', current.channelId);
      else await interaction.showModal(buildSupportModal(form));
      acknowledgementConfirmed = true;
      return true;
    }
    acknowledgementStarted = true;
    const acknowledgement = interaction.deferReply({ flags: MessageFlags.Ephemeral }).then(() => {
      acknowledgementConfirmed = true; return null;
    }, error => error);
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
    if ((acknowledgementStarted && !acknowledgementConfirmed) || interaction.replied) return true;
    const code = safeCode(error, EXTRA_CODES);
    const wording = code === 'SUPPORT_LIMIT' ? 'Only one support ticket can be active per person. Use My Ticket and close your current ticket before opening or reopening another.'
      : code === 'SUPPORT_CAPACITY' ? 'The Support Desk has reached its current capacity. Existing tickets are preserved. Please ask a server administrator for help.'
      : code === 'SUPPORT_FORBIDDEN' ? 'Only the ticket opener or an administrator can close or reopen it. Claim controls are for administrators.'
      : code === 'SUPPORT_CLAIM_CONFLICT' ? 'This ticket is claimed by another administrator, or only its current assignee may release it.'
      : ['SUPPORT_FORM_INVALID', 'SUPPORT_FORM_EXPIRED'].includes(code) ? 'This form is expired, used or no longer matches the original panel. Choose a support area again.'
      : code === 'SUPPORT_BUSY' ? 'That action is not available in the ticket’s current state. Its saved transition will be retried automatically.'
      : 'This request could not finish yet. Saved tickets are preserved and checked automatically. Use My Ticket to check progress. (' + code + ')';
    await answer(interaction, wording).catch(() => {});
  }
  return true;
}

module.exports = { provisionSupportDesk, handleSupportInteraction };

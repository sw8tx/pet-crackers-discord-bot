'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { readEmojiIds } = require('./community-theme.cjs');
const { assertCurrentAdministrator } = require('./admin-authority.cjs');
const { assertRoleChannelSafety, assertRoleMutationSafety } = require('./role-safety.cjs');
const fs = require('node:fs/promises');
const { ChannelType, MessageFlags, OverwriteType, PermissionFlagsBits: P } = require('discord.js');
const {
  dataDirectory, readJson, writeJson, lock, problem, safeCode, snowflake, nonce, object, now,
  loadLayout, isOwnedMessage, isOwnedInteractionReply, ensurePublicPanel,
} = require('./community-core.cjs');
const {
  APPLICATION_TICKET_UI_VERSION, APPLICATION_HISTORY_LIMIT, APPLICATION_RECORD_MAX_BYTES,
  newApplicationWorkflow, validateApplicationWorkflow, ensureApplicationWorkflow,
  normalizeApplicationNote, appendApplicationEvent, assertApplicationRecordBudget, assertApplicationDecisionBudget,
} = require('./application-workflow.cjs');
const {
  APPLICATION_VERSION: VERSION, APPLICATION_PANEL_VERSION, APPLICATION_IDS: IDS, APPLICATION_LIMITS: LIMITS,
  APPLICATION_FIELDS: FIELDS, ROLE_NAMES, buildApplicationPanel, buildApplicationModal,
  buildApplicationSummary, buildApplicationStatus, buildApplicationHistory, privateIds, applicationHistoryIds,
} = require('./application-content.cjs');

const ORIGINAL_PANEL_IDS = [IDS.tester, IDS.creator, IDS.mine];
const LEGACY_PANEL_IDS = [...ORIGINAL_PANEL_IDS, 'pc:support:area', 'pc:support:ingame', 'pc:support:ai'];
const PANEL_IDS = [...LEGACY_PANEL_IDS, 'pc:support:team'];
const FORM_TTL = 15 * 60 * 1000;
const READ = P.ViewChannel | P.ReadMessageHistory;
const WRITE = P.SendMessages | P.AttachFiles;
const THREADS = P.CreatePublicThreads | P.CreatePrivateThreads | P.SendMessagesInThreads;
const BOT_ALLOW = READ | WRITE | P.ManageChannels;
const REQUIRED = [P.ViewChannel, P.ReadMessageHistory, P.SendMessages, P.AttachFiles,
  P.ManageChannels, P.ManageRoles, P.CreatePublicThreads, P.CreatePrivateThreads, P.SendMessagesInThreads];
const EXTRA_CODES = ['APPLICATIONS_PENDING', 'FORM_INVALID', 'FORM_EXPIRED', 'APPLICATION_LIMIT',
  'APPLICATION_ALREADY_PENDING', 'ACTION_FORBIDDEN', 'APPLICATION_BUSY', 'CHANNEL_STATE_UNCERTAIN',
  'CHANNEL_CREATE_UNCERTAIN', 'CATEGORY_NAME_CONFLICT', 'CATEGORY_CREATE_UNCERTAIN', 'ROLE_STATE_UNCERTAIN',
  'ROLE_NAME_CONFLICT', 'ROLE_CREATE_UNCERTAIN', 'SAVED_ROLE_UNAVAILABLE', 'ROLE_HIERARCHY', 'ROLE_ACCESS_CONFLICT', 'ROLE_GRANT_PENDING', 'MEMBER_UNAVAILABLE',
  'ADMIN_REQUIRED', 'ADMIN_STATE_UNCERTAIN', 'APPLICATION_HISTORY_LIMIT', 'APPLICATION_RECORD_CAPACITY',
  'APPLICATION_CLAIM_CONFLICT', 'APPLICATION_VIEW_INVALID'];
const finalStatus = status => ['approved', 'declined'].includes(status);
const recordPath = (dir, id) => {
  if (!nonce(id)) throw problem('STATE_INVALID');
  return path.join(dir, 'applications', 'records', id + '.json');
};
const indexPath = dir => path.join(dir, 'applications.json');
const slot = (userId, kind) => userId + ':' + kind;
const validSlot = value => typeof value === 'string' && /^[0-9]{16,22}:(tester|creator)$/.test(value);
const nullableId = value => value === null || snowflake(value);
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
const randomNonce = () => crypto.randomBytes(12).toString('hex');
const definitelyRejected = error => [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(error?.status);

function validForm(form) {
  return object(form) && nonce(form.nonce) && snowflake(form.userId) && snowflake(form.guildId) &&
    snowflake(form.channelId) && snowflake(form.messageId) && timestamp(form.expiresAt) &&
    (['tester', 'creator'].includes(form.kind) ? form.applicationNonce === null
      : ['decline', 'request_info', 'add_details'].includes(form.kind) && nonce(form.applicationNonce));
}
function decisionKey(record) {
  const decision = record.decision;
  return decision ? decision.action + ':' + decision.actorId + ':' + decision.at : null;
}
function validHistoryView(view) {
  return object(view) && nonce(view.nonce) && nonce(view.applicationNonce) && snowflake(view.userId) &&
    snowflake(view.guildId) && snowflake(view.channelId) && snowflake(view.sourceMessageId) && nullableId(view.messageId) &&
    timestamp(view.createdAt) && timestamp(view.expiresAt) && view.expiresAt === view.createdAt + FORM_TTL &&
    Number.isSafeInteger(view.entryCount) && view.entryCount >= 0 && view.entryCount <= APPLICATION_HISTORY_LIMIT &&
    typeof view.includeDecision === 'boolean' && (view.includeDecision
      ? typeof view.decisionKey === 'string' && /^(approve|decline):[0-9]{16,22}:[0-9]{1,16}$/.test(view.decisionKey)
      : view.decisionKey === null) &&
    Number.isSafeInteger(view.page) && view.page >= 0 && view.page <= view.entryCount + (view.includeDecision ? 1 : 0) &&
    (view.messageId === null ? view.renderedPage === null : Number.isSafeInteger(view.renderedPage) && view.renderedPage >= 0 &&
      view.renderedPage <= view.entryCount + (view.includeDecision ? 1 : 0)) &&
    nullableId(view.lastActionId);
}
function validateState(state) {
  if (!object(state) || state.schema !== 1 || state.version !== VERSION || !snowflake(state.guildId) ||
      !snowflake(state.channelId) || !snowflake(state.messageId) || !nullableId(state.categoryId) ||
      typeof state.categoryAttempted !== 'boolean' || (state.categoryId && !state.categoryAttempted) ||
      !object(state.roleIds) || !object(state.roleAttempted) || !object(state.active) || !object(state.latest) || !object(state.forms) ||
      (state.scanAfter !== null && !nonce(state.scanAfter)) ||
      (state.migrationAfter !== undefined && state.migrationAfter !== null && !nonce(state.migrationAfter))) throw problem('STATE_INVALID');
  if (Object.keys(state.roleIds).length !== 2 || Object.keys(state.roleAttempted).length !== 2 ||
      !['tester', 'creator'].every(kind => nullableId(state.roleIds[kind]) && typeof state.roleAttempted[kind] === 'boolean')) throw problem('STATE_INVALID');
  if (Object.keys(state.active).length > 500 || Object.keys(state.latest).length > 10000 || Object.keys(state.forms).length > 500) throw problem('STATE_INVALID');
  const activeNonces = new Set();
  for (const [key, id] of Object.entries(state.active)) {
    if (!validSlot(key) || !nonce(id) || activeNonces.has(id) || state.latest[key] !== id) throw problem('STATE_INVALID');
    activeNonces.add(id);
  }
  for (const [key, id] of Object.entries(state.latest)) if (!validSlot(key) || !nonce(id)) throw problem('STATE_INVALID');
  for (const [userId, form] of Object.entries(state.forms)) {
    if (!snowflake(userId) || !validForm(form) || form.userId !== userId || form.guildId !== state.guildId) throw problem('STATE_INVALID');
  }
  if (state.historyViews !== undefined) {
    if (!object(state.historyViews) || Object.keys(state.historyViews).length > 500) throw problem('STATE_INVALID');
    for (const [userId, view] of Object.entries(state.historyViews)) {
      if (!validHistoryView(view) || view.userId !== userId || view.guildId !== state.guildId) throw problem('STATE_INVALID');
    }
  }
  return state;
}
async function bound(dir, client) {
  const { layout, guild, botId } = await loadLayout(client, dir);
  const raw = await readJson(indexPath(dir), 4 * 1024 * 1024);
  if (!raw) throw problem('APPLICATIONS_PENDING');
  const state = validateState(raw);
  if (state.guildId !== guild.id || state.channelId !== layout.channelIds.support) throw problem('GUILD_BINDING_CONFLICT');
  return { state, guild, botId };
}
// This lock contains local reads/writes only. Opening a modal never waits for a
// channel create, history fetch, role grant or other network operation.
async function updateState(dir, client, action) {
  return lock(dir + ':applications-state', async () => {
    const context = await bound(dir, client);
    const result = await action(context.state, context);
    validateState(context.state);
    await writeJson(indexPath(dir), context.state);
    return result;
  });
}
function validateRecord(record, id, state) {
  if (!object(record) || record.schema !== 1 || record.version !== VERSION || record.nonce !== id || !nonce(id) ||
      !snowflake(record.userId) || record.guildId !== state.guildId || record.sourceChannelId !== state.channelId ||
      !FIELDS[record.kind] || !object(record.fields) || !timestamp(record.createdAt) ||
      !['preparing', 'pending', 'approving', 'declining', 'approved', 'declined'].includes(record.status) ||
      !nullableId(record.channelId) || !nullableId(record.messageId) || typeof record.channelAttempted !== 'boolean' ||
      typeof record.messageAttempted !== 'boolean' || (record.channelId && !record.channelAttempted) ||
      (record.messageId && (!record.channelId || !record.messageAttempted)) ||
      (record.roleGrantedAt !== null && !timestamp(record.roleGrantedAt))) throw problem('STATE_INVALID');
  if (Object.keys(record.fields).length !== FIELDS[record.kind].length || !FIELDS[record.kind].every(key =>
    typeof record.fields[key] === 'string' && record.fields[key].trim() && record.fields[key].length <= LIMITS[key])) throw problem('STATE_INVALID');
  if (record.status !== 'preparing' && (!record.channelId || !record.messageId)) throw problem('STATE_INVALID');
  if (record.decision !== null && (!object(record.decision) || !['approve', 'decline'].includes(record.decision.action) ||
      !snowflake(record.decision.actorId) || !timestamp(record.decision.at) || typeof record.decision.reason !== 'string' ||
      record.decision.reason.length > LIMITS.reason)) throw problem('STATE_INVALID');
  if (['approving', 'approved'].includes(record.status) && record.decision?.action !== 'approve') throw problem('STATE_INVALID');
  if (['declining', 'declined'].includes(record.status) && (record.decision?.action !== 'decline' || !record.decision.reason.trim())) throw problem('STATE_INVALID');
  if (record.status === 'approved' && record.roleGrantedAt === null) throw problem('STATE_INVALID');
  if (['preparing', 'pending'].includes(record.status) && (record.decision !== null || record.roleGrantedAt !== null)) throw problem('STATE_INVALID');
  if (['declining', 'declined'].includes(record.status) && record.roleGrantedAt !== null) throw problem('STATE_INVALID');
  if (record.workflow !== undefined) validateApplicationWorkflow(record.workflow, record.userId);
  return record;
}
async function readRecord(dir, id, state) {
  const record = await readJson(recordPath(dir, id), APPLICATION_RECORD_MAX_BYTES);
  return validateRecord(record, id, state);
}
async function saveRecord(dir, record) {
  assertApplicationRecordBudget(record);
  await writeJson(recordPath(dir, record.nonce), record);
}
async function assertNoOrphanRecords(dir) {
  let directory;
  try {
    directory = await fs.opendir(path.join(dir, 'applications', 'records'));
    // Missing index data cannot be interpreted as a fresh installation when
    // any application records survive. Keep private decisions and slots intact.
    if (await directory.read()) throw problem('STATE_INVALID');
  } catch (error) {
    if (error.code !== 'ENOENT') throw problem('STATE_INVALID');
  } finally { if (directory) await directory.close(); }
}
function isAdmin(interaction, guild) {
  return interaction.user?.id === guild.ownerId || interaction.memberPermissions?.has(P.Administrator) === true;
}
function verifyPublic(interaction, state, botId) {
  if (interaction.guildId !== state.guildId || interaction.channelId !== state.channelId ||
      interaction.message?.id !== state.messageId || !(isOwnedMessage(interaction.message, botId, PANEL_IDS) ||
      isOwnedMessage(interaction.message, botId, LEGACY_PANEL_IDS) ||
      isOwnedMessage(interaction.message, botId, ORIGINAL_PANEL_IDS))) throw problem('FORM_INVALID');
}
function verifyPrivate(interaction, record, botId) {
  if (interaction.guildId !== record.guildId || interaction.channelId !== record.channelId ||
      interaction.message?.id !== record.messageId || !ownedApplication(interaction.message, botId, record.nonce)) throw problem('FORM_INVALID');
}
function ownedApplication(message, botId, id) {
  return isOwnedMessage(message, botId, privateIds(id)) || isOwnedMessage(message, botId, privateIds(id, { legacy: true }));
}
async function botPermissions(guild) {
  const me = guild.members.me || await guild.members.fetchMe();
  if (!me || !REQUIRED.every(bit => me.permissions?.has(bit))) throw problem('MISSING_PERMISSIONS');
  return me;
}
function overwrites(guildId, botId, userId, closed = false) {
  const entries = [{ id: guildId, type: OverwriteType.Role, allow: 0n, deny: P.ViewChannel },
    { id: botId, type: OverwriteType.Member, allow: BOT_ALLOW, deny: 0n }];
  if (userId) entries.push({ id: userId, type: OverwriteType.Member, allow: READ | (closed ? 0n : WRITE), deny: THREADS | (closed ? WRITE : 0n) });
  return entries;
}
function privateChannel(channel, guild, botId, userId, closed = false, readOnly = false) {
  const expected = overwrites(guild.id, botId, userId, closed);
  const actual = channel?.permissionOverwrites?.cache;
  if (!channel || channel.guildId !== guild.id || channel.type !== (userId ? ChannelType.GuildText : ChannelType.GuildCategory) ||
      !actual || actual.size !== expected.length || channel.permissionsFor(guild.roles.everyone)?.has(P.ViewChannel)) throw problem('PRIVATE_CHANNEL_CONFLICT');
  for (const item of expected) {
    const found = actual.get(item.id);
    if (!found || found.type !== item.type || found.allow?.bitfield !== item.allow || found.deny?.bitfield !== item.deny) throw problem('PRIVATE_CHANNEL_CONFLICT');
  }
  const required = readOnly ? [P.ViewChannel, P.ReadMessageHistory]
    : [P.ViewChannel, P.ReadMessageHistory, P.SendMessages, P.ManageChannels, P.ManageRoles];
  if (!required.every(bit => channel.permissionsFor(guild.members.me)?.has(bit))) throw problem('MISSING_PERMISSIONS');
  return channel;
}
async function freshChannels(guild, sourceId, requireSource = true) {
  const all = await guild.channels.fetch();
  if (!all || typeof all.values !== 'function' || (requireSource && !all.has(sourceId))) throw problem('CHANNEL_STATE_UNCERTAIN');
  for (const channel of all.values()) if (!snowflake(channel?.id) || channel.guildId !== guild.id) throw problem('CHANNEL_STATE_UNCERTAIN');
  return all;
}
async function ensureCategory(dir, client) {
  return lock(dir + ':applications-category', async () => {
    const { state, guild, botId } = await bound(dir, client);
    await botPermissions(guild);
    const all = await freshChannels(guild, state.channelId);
    if (state.categoryId) {
      if (!all.has(state.categoryId)) throw problem('SAVED_CHANNEL_UNAVAILABLE');
      return privateChannel(all.get(state.categoryId), guild, botId);
    }
    const matches = [...all.values()].filter(channel => channel.name === 'Applications');
    if (matches.length > 1 || (matches.length && !state.categoryAttempted)) throw problem('CATEGORY_NAME_CONFLICT');
    let category = matches[0];
    if (!category) {
      if (state.categoryAttempted) throw problem('CATEGORY_CREATE_UNCERTAIN');
      await updateState(dir, client, current => { current.categoryAttempted = true; });
      try {
        category = await guild.channels.create({ name: 'Applications', type: ChannelType.GuildCategory,
          permissionOverwrites: overwrites(guild.id, botId), reason: 'Requested private Pet Crackers applications' });
      } catch (error) {
        if (definitelyRejected(error)) await updateState(dir, client, current => { current.categoryAttempted = false; });
        throw error;
      }
    }
    if (!snowflake(category?.id)) throw problem('CHANNEL_STATE_UNCERTAIN');
    privateChannel(category, guild, botId);
    await updateState(dir, client, current => { current.categoryId = category.id; });
    return category;
  });
}
const marker = record => 'Pet Crackers application ' + record.nonce + ' | ' + record.kind + ' | applicant ' + record.userId;
function applicationChannel(channel, record, state, guild, botId, closed = false, readOnly = false) {
  if (!channel || (record.channelId && channel.id !== record.channelId) ||
      channel.parentId !== state.categoryId || channel.topic !== marker(record)) throw problem('PRIVATE_CHANNEL_CONFLICT');
  return privateChannel(channel, guild, botId, record.userId, closed, readOnly);
}
async function ensureChannel(dir, client, record) {
  await ensureCategory(dir, client);
  const { state, guild, botId } = await bound(dir, client);
  const all = await freshChannels(guild, state.channelId);
  privateChannel(all.get(state.categoryId), guild, botId);
  if (record.channelId) {
    if (!all.has(record.channelId)) throw problem('SAVED_CHANNEL_UNAVAILABLE');
    return applicationChannel(all.get(record.channelId), record, state, guild, botId);
  }
  const matches = [...all.values()].filter(channel => channel.topic === marker(record));
  if (matches.length > 1 || (matches.length && !record.channelAttempted)) throw problem('PRIVATE_CHANNEL_CONFLICT');
  let channel = matches[0];
  if (!channel) {
    if (record.channelAttempted) throw problem('CHANNEL_CREATE_UNCERTAIN');
    record.channelAttempted = true;
    await saveRecord(dir, record);
    try {
      channel = await guild.channels.create({ name: (record.kind === 'tester' ? 'tester-' : 'creator-') + record.nonce.slice(0, 12),
        type: ChannelType.GuildText, parent: state.categoryId, topic: marker(record),
        permissionOverwrites: overwrites(guild.id, botId, record.userId), reason: 'Requested private Pet Crackers application' });
    } catch (error) {
      if (definitelyRejected(error)) { record.channelAttempted = false; await saveRecord(dir, record); }
      throw error;
    }
  }
  if (!snowflake(channel?.id)) throw problem('CHANNEL_STATE_UNCERTAIN');
  applicationChannel(channel, record, state, guild, botId);
  record.channelId = channel.id;
  await saveRecord(dir, record);
  return channel;
}
async function summaryMessage(channel, record, botId) {
  if (record.messageId) {
    let message;
    try { message = await channel.messages.fetch({ message: record.messageId, force: true, cache: false }); }
    catch (error) {
      if (Number(error?.code) === 10008 && (error.status === undefined || error.status === 404)) throw problem('MESSAGE_UNAVAILABLE');
      throw error;
    }
    if (!message) throw problem('HISTORY_UNCERTAIN');
    if (message.id !== record.messageId || !ownedApplication(message, botId, record.nonce)) throw problem('MESSAGE_CONFLICT');
    return message;
  }
  // One bounded authoritative scan recognizes both the original two controls
  // and the new review controls. An uncertain old send must not be duplicated.
  const found = new Map(); const seen = new Set(); let before;
  for (let page = 0; page < 10; page++) {
    const batch = await channel.messages.fetch({ limit: 100, cache: false, ...(before ? { before } : {}) });
    if (!batch || typeof batch.values !== 'function') throw problem('HISTORY_UNCERTAIN');
    const rows = [...batch.values()];
    if (rows.length > 100 || rows.some(item => !snowflake(item?.id) || seen.has(item.id))) throw problem('HISTORY_UNCERTAIN');
    for (const item of rows) { seen.add(item.id); if (ownedApplication(item, botId, record.nonce)) found.set(item.id, item); }
    if (found.size > 1) throw problem('AMBIGUOUS_EXISTING_MESSAGE');
    if (rows.length < 100) return found.values().next().value || null;
    const oldest = rows.reduce((id, item) => BigInt(item.id) < BigInt(id) ? item.id : id, rows[0].id);
    if (before && BigInt(oldest) >= BigInt(before)) throw problem('HISTORY_UNCERTAIN');
    before = oldest;
  }
  throw problem('HISTORY_UNCERTAIN');
}
async function createSummary(dir, client, record, channel, options) {
  const legacy = record.workflow === undefined;
  const workflow = ensureApplicationWorkflow(record, now(options));
  if (legacy) await saveRecord(dir, record);
  let message = await summaryMessage(channel, record, client.user.id);
  let sent = false;
  if (!message) {
    if (record.messageAttempted) throw problem('MESSAGE_CREATE_UNCERTAIN');
    record.messageAttempted = true;
    await saveRecord(dir, record);
    try { channel = (await loadPrivateChannel(dir, client, record)).channel; }
    catch (error) {
      // The final destination check failed before any POST. A failed marker
      // retirement remains uncertain on disk and cannot cause a second send.
      record.messageAttempted = false; await saveRecord(dir, record);
      throw error;
    }
    try {
      message = await channel.send({ ...buildApplicationSummary({ ...record, status: 'pending' }, options), nonce: record.nonce, enforceNonce: true });
    } catch (error) {
      if (definitelyRejected(error)) { record.messageAttempted = false; await saveRecord(dir, record); }
      throw error;
    }
    sent = true;
  }
  if (!ownedApplication(message, client.user.id, record.nonce)) throw problem('MESSAGE_CONFLICT');
  record.messageId = message.id;
  record.status = 'pending';
  if (sent) { workflow.uiVersion = APPLICATION_TICKET_UI_VERSION; workflow.renderedRevision = workflow.revision; }
  await saveRecord(dir, record);
  if (!sent) await renderSummary(dir, client, record, options);
}
async function loadPrivateChannel(dir, client, record, mayBeArchived = false, readOnly = false) {
  const { state, guild, botId } = await bound(dir, client);
  const cache = guild.channels.cache;
  if (!readOnly) await botPermissions(guild);
  const all = await freshChannels(guild, state.channelId, false);
  if (!all.has(state.categoryId) || !all.has(record.channelId)) throw problem('SAVED_CHANNEL_UNAVAILABLE');
  const category = all.get(state.categoryId);
  if (category?.id !== state.categoryId) throw problem('PRIVATE_CHANNEL_CONFLICT');
  privateChannel(category, guild, botId, undefined, false, readOnly);
  const channel = all.get(record.channelId);
  let closed = false;
  try { applicationChannel(channel, record, state, guild, botId, false, readOnly); }
  catch (error) {
    if (!mayBeArchived || error.code !== 'PRIVATE_CHANNEL_CONFLICT') throw error;
    applicationChannel(channel, record, state, guild, botId, true, readOnly);
    closed = true;
  }
  // The full REST response establishes the source. Later SDK cache events may
  // only invalidate that evidence, never establish a previously missing source.
  const assertCurrent = () => {
    if (category?.id !== state.categoryId) throw problem('PRIVATE_CHANNEL_CONFLICT');
    privateChannel(category, guild, botId, undefined, false, readOnly);
    applicationChannel(channel, record, state, guild, botId, closed, readOnly);
    if (cache && guild.channels.cache !== cache) throw problem('PRIVATE_CHANNEL_CONFLICT');
    // These SDK reads use cache:true. Missing entries after a successful read
    // invalidate it even when a ChannelDelete arrived before this continuation.
    if (cache && (!cache.has(state.categoryId) || !cache.has(record.channelId))) throw problem('SAVED_CHANNEL_UNAVAILABLE');
    const currentCategory = cache?.get?.(state.categoryId); const currentChannel = cache?.get?.(record.channelId);
    if (currentCategory) {
      if (currentCategory.id !== state.categoryId) throw problem('PRIVATE_CHANNEL_CONFLICT');
      privateChannel(currentCategory, guild, botId, undefined, false, readOnly);
    }
    if (currentChannel) applicationChannel(currentChannel, record, state, guild, botId, closed, readOnly);
  };
  assertCurrent();
  return { channel, closed, guild, assertCurrent };
}
function renderPending(record) {
  return !record.workflow || record.workflow.uiVersion !== APPLICATION_TICKET_UI_VERSION ||
    record.workflow.renderedRevision !== record.workflow.revision;
}
async function renderSummary(dir, client, record, options, status = record.status) {
  const legacy = record.workflow === undefined;
  const workflow = ensureApplicationWorkflow(record, now(options));
  if (legacy) await saveRecord(dir, record);
  const expectedClosed = finalStatus(status);
  const initial = await loadPrivateChannel(dir, client, record, true);
  if (initial.closed !== expectedClosed) throw problem('PRIVATE_CHANNEL_CONFLICT');
  const message = await summaryMessage(initial.channel, record, client.user.id);
  if (!message) throw problem('MESSAGE_UNAVAILABLE');
  const payload = buildApplicationSummary({ ...record, status }, options);
  const current = await loadPrivateChannel(dir, client, record, true);
  if (current.closed !== expectedClosed) throw problem('PRIVATE_CHANNEL_CONFLICT');
  const edited = await message.edit(payload);
  if (edited?.id !== record.messageId || !isOwnedMessage(edited, client.user.id, privateIds(record.nonce))) throw problem('MESSAGE_CONFLICT');
  workflow.uiVersion = APPLICATION_TICKET_UI_VERSION; workflow.renderedRevision = workflow.revision;
  await saveRecord(dir, record);
}
async function applicationRole(dir, client, kind, privateChannelId) {
  return lock(dir + ':applications-roles', async () => {
    if (!snowflake(privateChannelId)) throw problem('STATE_INVALID');
    const { state, guild } = await bound(dir, client);
    const me = await guild.members.fetchMe({ force: true });
    if (!me?.permissions?.has(P.ManageRoles)) throw problem('MISSING_PERMISSIONS');
    const roles = await guild.roles.fetch();
    if (!roles || typeof roles.values !== 'function' || !roles.has(guild.id)) throw problem('ROLE_STATE_UNCERTAIN');
    for (const role of roles.values()) if (!snowflake(role?.id) || typeof role.name !== 'string' ||
      (role.guild?.id !== undefined && role.guild.id !== guild.id)) throw problem('ROLE_STATE_UNCERTAIN');
    const matches = [...roles.values()].filter(role => role.name === ROLE_NAMES[kind]);
    const safe = role => role.id !== guild.id && role.managed === false && role.permissions?.bitfield === 0n;
    if (matches.length > 1 || matches.some(role => !safe(role))) throw problem('ROLE_NAME_CONFLICT');
    let role;
    if (state.roleIds[kind]) {
      role = roles.get(state.roleIds[kind]);
      if (!role) throw problem('SAVED_ROLE_UNAVAILABLE');
      if (role.name !== ROLE_NAMES[kind] || !safe(role) || matches[0]?.id !== role.id) throw problem('ROLE_NAME_CONFLICT');
    } else {
      role = matches[0];
      if (!role) {
        if (state.roleAttempted[kind]) throw problem('ROLE_CREATE_UNCERTAIN');
        await updateState(dir, client, current => { current.roleAttempted[kind] = true; });
        try {
          role = await guild.roles.create({ name: ROLE_NAMES[kind], permissions: 0n, hoist: false, mentionable: false,
            colors: { primaryColor: kind === 'tester' ? 0x8DDDC9 : 0xB99AF3 }, reason: 'Approved Pet Crackers application role' });
        } catch (error) {
          if (definitelyRejected(error)) await updateState(dir, client, current => { current.roleAttempted[kind] = false; });
          throw error;
        }
        if (!role || !snowflake(role.id) || role.name !== ROLE_NAMES[kind] || !safe(role) || roles.has(role.id)) throw problem('ROLE_STATE_UNCERTAIN');
      }
      await updateState(dir, client, current => { current.roleIds[kind] = role.id; });
    }
    if (!me.roles?.highest || typeof me.roles.highest.comparePositionTo !== 'function' || me.roles.highest.comparePositionTo(role) <= 0) throw problem('ROLE_HIERARCHY');
    // The verified private application is the authoritative completeness anchor.
    // Removing the public application hub must not strand an existing review.
    await assertRoleChannelSafety(guild, [role.id], [privateChannelId]);
    return role;
  });
}
async function grantRole(dir, client, record, options) {
  if (record.roleGrantedAt !== null) return;
  const role = await applicationRole(dir, client, record.kind, record.channelId);
  const { state, guild } = await bound(dir, client);
  const fetchMember = async () => {
    const member = await guild.members.fetch({ user: record.userId, force: true, cache: false });
    if (!member || member.id !== record.userId || !member.roles?.cache || (member.guild?.id && member.guild.id !== guild.id)) throw problem('MEMBER_UNAVAILABLE');
    return member;
  };
  let member = await fetchMember();
  if (!member.roles.cache.has(role.id)) {
    // Recheck after the member lookup, including roles recovered from an
    // uncertain creation. Existing member/manual role collections stay intact.
    const { channels } = await assertRoleMutationSafety(guild, { botId: client.user.id,
      roles: [{ id: role.id, name: ROLE_NAMES[record.kind] }], sourceIds: [record.channelId] });
    // The target-member lookup and role checks can outlive the earlier ticket
    // snapshot. Reuse the guard's last authoritative channel response, with no
    // further network wait between role/private-source checks and the PUT.
    privateChannel(channels.get(state.categoryId), guild, client.user.id);
    try { applicationChannel(channels.get(record.channelId), record, state, guild, client.user.id); }
    catch (error) {
      if (error.code !== 'PRIVATE_CHANNEL_CONFLICT') throw error;
      applicationChannel(channels.get(record.channelId), record, state, guild, client.user.id, true);
    }
    let failure;
    // A single role ID uses Discord's idempotent PUT endpoint. Never replace the
    // member's whole role collection or infer approval from a cached response.
    try { await member.roles.add(role.id, 'Approved Pet Crackers ' + ROLE_NAMES[record.kind] + ' application'); }
    catch (error) { failure = error; }
    member = await fetchMember();
    if (!member.roles.cache.has(role.id)) throw failure || problem('ROLE_GRANT_PENDING');
  }
  record.roleGrantedAt = now(options);
  await saveRecord(dir, record);
}
async function archiveDecision(dir, client, record, options) {
  const targetStatus = record.status === 'approving' ? 'approved' : 'declined';
  let context = await loadPrivateChannel(dir, client, record, true);
  const message = await summaryMessage(context.channel, record, client.user.id);
  if (!message) throw problem('MESSAGE_UNAVAILABLE');
  context = await loadPrivateChannel(dir, client, record, true);
  const { channel, closed } = context;
  if (!closed) await channel.permissionOverwrites.edit(record.userId, {
    SendMessages: false, AttachFiles: false, CreatePublicThreads: false, CreatePrivateThreads: false, SendMessagesInThreads: false,
  }, { type: OverwriteType.Member, reason: 'Archive a reviewed Pet Crackers application' });
  if (!(await loadPrivateChannel(dir, client, record, true)).closed) throw problem('PRIVATE_CHANNEL_CONFLICT');
  await renderSummary(dir, client, record, options, targetStatus);
  record.status = targetStatus;
  await saveRecord(dir, record);
}
async function releaseSlot(dir, client, record) {
  await updateState(dir, client, state => {
    const key = slot(record.userId, record.kind);
    if (state.active[key] === record.nonce) delete state.active[key];
  });
}
async function resumeRecord(dir, client, id, options = {}) {
  return lock(dir + ':application:' + id, async () => {
    const { state, guild } = await bound(dir, client);
    options = { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, guild) };
    const record = await readRecord(dir, id, state);
    if (!finalStatus(record.status) && state.active[slot(record.userId, record.kind)] !== id) throw problem('STATE_INVALID');
    if (record.status === 'preparing') {
      const channel = await ensureChannel(dir, client, record);
      await createSummary(dir, client, record, channel, options);
    } else if (record.status === 'approving') {
      // Check privacy and the original summary before making any member change.
      const { channel } = await loadPrivateChannel(dir, client, record, true);
      await summaryMessage(channel, record, client.user.id);
      await loadPrivateChannel(dir, client, record, true);
      await grantRole(dir, client, record, options);
      await archiveDecision(dir, client, record, options);
    } else if (record.status === 'declining') await archiveDecision(dir, client, record, options);
    else if (renderPending(record)) await renderSummary(dir, client, record, options);
    if (finalStatus(record.status)) await releaseSlot(dir, client, record);
    return record;
  });
}
async function migrateApplications(dir, client, options) {
  const { state } = await bound(dir, client);
  let names;
  try { names = await fs.readdir(path.join(dir, 'applications', 'records')); }
  catch (error) { if (error.code === 'ENOENT') return; throw problem('STATE_INVALID'); }
  const ids = names.filter(name => /^[a-f0-9]{24}\.json$/.test(name)).map(name => name.slice(0, -5)).sort();
  const ordered = [...ids.filter(id => !state.migrationAfter || id > state.migrationAfter), ...ids.filter(id => state.migrationAfter && id <= state.migrationAfter)];
  let attempts = 0; let firstError;
  for (const id of ordered.slice(0, 30)) {
    if (attempts >= 3) break;
    try {
      await lock(dir + ':application:' + id, async () => {
        const context = await bound(dir, client); const record = await readRecord(dir, id, context.state);
        // Active records already have their independent recovery budget above.
        // This small migration pass gives older closed decisions the new UI.
        if (!finalStatus(record.status) || !renderPending(record)) return;
        attempts++;
        await renderSummary(dir, client, record, { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, context.guild) });
      });
    } catch (error) { firstError ||= error; }
    await updateState(dir, client, current => { current.migrationAfter = id; });
  }
  if (firstError) throw firstError;
}
async function provisionApplications(client, options = {}) {
  const dir = dataDirectory(options);
  return lock(dir + ':applications-provision', async () => {
    const result = { status: 'pending', version: VERSION, guildId: null, created: false, updated: false };
    try {
      try {
        const prior = await readJson(indexPath(dir), 4 * 1024 * 1024);
        if (prior) await bound(dir, client);
        else await assertNoOrphanRecords(dir);
        const themeContext = await loadLayout(client, dir);
        const emojiIds = await readEmojiIds(dir, themeContext.guild);
        const panel = await ensurePublicPanel(client, { dataDir: dir, feature: 'applications-panel', channelKey: 'support',
          version: APPLICATION_PANEL_VERSION, payload: buildApplicationPanel({ emojiIds }), expectedIds: PANEL_IDS,
          legacyExpectedIds: [LEGACY_PANEL_IDS, ORIGINAL_PANEL_IDS], now: options.now });
        Object.assign(result, panel, { status: 'pending' });
        await lock(dir + ':applications-state', async () => {
          const existing = await readJson(indexPath(dir), 4 * 1024 * 1024);
          if (existing) {
            const state = validateState(existing);
            if (state.guildId !== panel.guildId || state.channelId !== panel.channelId || state.messageId !== panel.messageId) throw problem('GUILD_BINDING_CONFLICT');
          } else {
            await assertNoOrphanRecords(dir);
            await writeJson(indexPath(dir), { schema: 1, version: VERSION, guildId: panel.guildId, channelId: panel.channelId,
              messageId: panel.messageId, categoryId: null, categoryAttempted: false, roleIds: { tester: null, creator: null },
              roleAttempted: { tester: false, creator: false }, active: {}, latest: {}, forms: {}, scanAfter: null });
          }
        });
      } catch (error) { result.code = safeCode(error, EXTRA_CODES); }
      // A manually removed public panel must not prevent finishing a decision
      // already authorized in a private application channel.
      const { state } = await bound(dir, client);
      result.guildId = state.guildId;
      const ids = [...new Set(Object.values(state.active))].sort();
      const ordered = [...ids.filter(id => !state.scanAfter || id > state.scanAfter), ...ids.filter(id => state.scanAfter && id <= state.scanAfter)];
      for (const id of ordered.slice(0, 12)) {
        try { await resumeRecord(dir, client, id, options); }
        catch (error) { result.code ||= safeCode(error, EXTRA_CODES); }
        await updateState(dir, client, current => { current.scanAfter = id; });
      }
      try { await migrateApplications(dir, client, options); }
      catch (error) { result.code ||= safeCode(error, EXTRA_CODES); }
      await updateState(dir, client, current => {
        for (const [userId, form] of Object.entries(current.forms)) if (form.expiresAt <= now(options)) delete current.forms[userId];
        for (const [userId, view] of Object.entries(current.historyViews || {})) if (view.expiresAt <= now(options)) delete current.historyViews[userId];
      });
      if (!result.code) result.status = 'complete';
    } catch (error) { result.code ||= safeCode(error, EXTRA_CODES); }
    await writeJson(path.join(dir, 'applications-status.json'), { ...result, updatedAt: new Date(now(options)).toISOString() }).catch(() => {});
    return result;
  });
}
const replyProgress = new WeakMap();
function startReplyProgress(interaction) {
  if (replyProgress.has(interaction)) return;
  const state = { shown: false, pending: null, timer: null };
  replyProgress.set(interaction, state);
  state.timer = setTimeout(() => {
    if (!interaction.deferred || interaction.replied) return;
    state.shown = true;
    const payload = buildApplicationStatus('⏳ Your request is being checked. The bot is verifying the saved application, permissions and role. Do not click again yet.');
    payload.flags = MessageFlags.IsComponentsV2;
    state.pending = Promise.resolve().then(() => interaction.editReply(payload)).catch(() => {});
  }, 8000);
  state.timer.unref?.();
}
async function finishReplyProgress(interaction) {
  const progress = replyProgress.get(interaction);
  if (!progress) return;
  clearTimeout(progress.timer);
  if (progress.pending) await progress.pending;
}
async function answer(interaction, content) {
  await finishReplyProgress(interaction);
  const payload = buildApplicationStatus(content);
  if (interaction.deferred) { payload.flags = MessageFlags.IsComponentsV2; await interaction.editReply(payload); }
  else await interaction.reply(payload);
}
function description(record) {
  const status = ({ preparing: 'Preparing your private channel', pending: record.workflow?.stage === 'waiting_on_applicant' ? 'Waiting for your reply' : 'Pending review', approving: 'Approval in progress',
    declining: 'Decision in progress', approved: 'Approved', declined: 'Declined' })[record.status];
  return '**' + ROLE_NAMES[record.kind] + ':** ' + status + (record.channelId ? '\n<#' + record.channelId + '>' : ' — check again shortly.');
}
async function openForm(dir, interaction, kind, options, applicationNonce = null) {
  let form;
  let current;
  await updateState(dir, interaction.client, async (state, { guild, botId }) => {
    if (!snowflake(interaction.user?.id) || interaction.user.id === botId) throw problem('FORM_INVALID');
    if (['decline', 'request_info', 'add_details'].includes(kind)) {
      const record = await readRecord(dir, applicationNonce, state);
      verifyPrivate(interaction, record, botId);
      if ((kind !== 'add_details' || interaction.user.id !== record.userId) && !isAdmin(interaction, guild)) throw problem('ACTION_FORBIDDEN');
      if (record.status !== 'pending') throw problem('APPLICATION_BUSY');
      const key = slot(record.userId, record.kind);
      if (state.active[key] !== record.nonce || state.latest[key] !== record.nonce) throw problem('STATE_INVALID');
      if (kind !== 'decline' && (record.workflow?.history.length || 0) >= APPLICATION_HISTORY_LIMIT) throw problem('APPLICATION_HISTORY_LIMIT');
    } else {
      verifyPublic(interaction, state, botId);
      const active = state.active[slot(interaction.user.id, kind)];
      if (active) {
        const saved = await readRecord(dir, active, state);
        if (saved.userId !== interaction.user.id || saved.kind !== kind) throw problem('STATE_INVALID');
        current = saved; return;
      }
    }
    for (const [userId, saved] of Object.entries(state.forms)) if (saved.expiresAt <= now(options)) delete state.forms[userId];
    if (Object.keys(state.forms).length >= 500 && !state.forms[interaction.user.id]) throw problem('APPLICATION_LIMIT');
    form = { nonce: randomNonce(), kind, applicationNonce, userId: interaction.user.id, guildId: interaction.guildId,
      channelId: interaction.channelId, messageId: interaction.message.id, expiresAt: now(options) + FORM_TTL };
    state.forms[interaction.user.id] = form;
  });
  return { form, current };
}
function formFor(state, interaction, id, options) {
  const form = state.forms[interaction.user.id];
  if (!form || form.nonce !== id || form.userId !== interaction.user.id || form.guildId !== interaction.guildId ||
      form.channelId !== interaction.channelId || form.messageId !== interaction.message?.id) throw problem('FORM_INVALID');
  if (form.expiresAt <= now(options)) throw problem('FORM_EXPIRED');
  return form;
}
function formFields(interaction, kind) {
  const values = {};
  for (const key of FIELDS[kind]) {
    const value = interaction.fields.getTextInputValue(key);
    if (typeof value !== 'string' || !value.trim() || value.length > LIMITS[key]) throw problem('FORM_INVALID');
    values[key] = value.trim();
  }
  return values;
}
async function submitApplication(dir, interaction, id, options) {
  await updateState(dir, interaction.client, async (state, { botId }) => {
    const form = formFor(state, interaction, id, options);
    if (!FIELDS[form.kind]) throw problem('FORM_INVALID');
    verifyPublic(interaction, state, botId);
    const key = slot(form.userId, form.kind);
    if (state.active[key]) throw problem('APPLICATION_ALREADY_PENDING');
    if (Object.keys(state.active).length >= 500 || (!state.latest[key] && Object.keys(state.latest).length >= 10000)) throw problem('APPLICATION_LIMIT');
    const fields = formFields(interaction, form.kind);
    const prior = await readJson(recordPath(dir, id), APPLICATION_RECORD_MAX_BYTES);
    if (prior) {
      const saved = validateRecord(prior, id, state);
      if (saved.userId !== form.userId || saved.kind !== form.kind || saved.status !== 'preparing' ||
        JSON.stringify(saved.fields) !== JSON.stringify(fields)) throw problem('FORM_INVALID');
    } else await saveRecord(dir, { schema: 1, version: VERSION, nonce: id, guildId: state.guildId, sourceChannelId: state.channelId,
      userId: form.userId, kind: form.kind, fields, createdAt: now(options), status: 'preparing', channelId: null,
      messageId: null, channelAttempted: false, messageAttempted: false, decision: null, roleGrantedAt: null,
      workflow: newApplicationWorkflow(now(options)) });
    // The form consumption and active-slot reservation are one atomic write.
    // No Discord mutation happens before both the form and index are durable.
    state.active[key] = id;
    state.latest[key] = id;
    delete state.forms[interaction.user.id];
  });
  const record = await resumeRecord(dir, interaction.client, id, options);
  await answer(interaction, 'Your application has been submitted privately.\n\n' + description(record));
}
async function approveApplication(dir, interaction, id, options, acknowledgement = Promise.resolve(null)) {
  let existing;
  await lock(dir + ':application:' + id, async () => {
    const ack = await acknowledgement; if (ack) throw ack;
    const { state, guild, botId } = await bound(dir, interaction.client);
    const record = await readRecord(dir, id, state);
    verifyPrivate(interaction, record, botId);
    if (record.status !== 'pending') { existing = record; return; }
    if (!isAdmin(interaction, guild)) throw problem('ACTION_FORBIDDEN');
    if (state.active[slot(record.userId, record.kind)] !== id) throw problem('STATE_INVALID');
    const { channel } = await loadPrivateChannel(dir, interaction.client, record);
    await summaryMessage(channel, record, botId);
    const assertAccess = await authorizeNewDecision(dir, interaction, record, guild, botId);
    await updateState(dir, interaction.client, async current => {
      const latest = await readRecord(dir, record.nonce, current);
      const key = slot(record.userId, record.kind);
      if (latest.userId !== record.userId || latest.kind !== record.kind || current.active[key] !== record.nonce ||
          current.latest[key] !== record.nonce) throw problem('STATE_INVALID');
      if (latest.status !== 'pending') throw problem('APPLICATION_BUSY');
      verifyPrivate(interaction, latest, botId);
      assertAccess();
      ensureApplicationWorkflow(latest, now(options)); assertApplicationDecisionBudget(latest);
      latest.status = 'approving';
      latest.decision = { action: 'approve', actorId: interaction.user.id, at: now(options), reason: '' };
      await saveRecord(dir, latest);
    });
  });
  if (existing && existing.status !== 'approving') return answer(interaction, 'This application already has a decision in progress or is archived.\n\n' + description(existing));
  const record = await resumeRecord(dir, interaction.client, id, options);
  await answer(interaction, 'Application approved. The matching Discord role has been confirmed and the channel is archived.\n\n' + description(record));
}
async function authorizeNewDecision(dir, interaction, record, guild, botId) {
  const authority = await assertCurrentAdministrator(guild, interaction.user.id);
  // The member lookup is another network wait. Verify the exact private
  // surface again before saving a new decision based on its content.
  const { channel } = await loadPrivateChannel(dir, interaction.client, record);
  await summaryMessage(channel, record, botId);
  // A final summary read can itself outlive a privacy or destination change.
  // Do not save a new approval/decline against that earlier channel snapshot.
  const surface = await loadPrivateChannel(dir, interaction.client, record);
  const assertAccess = () => { authority.assertCurrent(); surface.assertCurrent(); };
  assertAccess();
  return assertAccess;
}
async function declineApplication(dir, interaction, id, options) {
  const initial = await bound(dir, interaction.client);
  const initialForm = formFor(initial.state, interaction, id, options);
  if (initialForm.kind !== 'decline') throw problem('FORM_INVALID');
  let applicationNonce;
  await lock(dir + ':application:' + initialForm.applicationNonce, async () => {
    const { state, guild, botId } = await bound(dir, interaction.client);
    const form = formFor(state, interaction, id, options);
    if (form.kind !== 'decline' || form.applicationNonce !== initialForm.applicationNonce) throw problem('FORM_INVALID');
    const record = await readRecord(dir, form.applicationNonce, state);
    verifyPrivate(interaction, record, botId);
    if (!isAdmin(interaction, guild)) throw problem('ACTION_FORBIDDEN');
    if (record.status !== 'pending') throw problem('APPLICATION_BUSY');
    const key = slot(record.userId, record.kind);
    if (state.active[key] !== record.nonce || state.latest[key] !== record.nonce) throw problem('STATE_INVALID');
    const reason = interaction.fields.getTextInputValue('reason');
    if (typeof reason !== 'string' || !reason.trim() || reason.length > LIMITS.reason) throw problem('FORM_INVALID');
    const { channel } = await loadPrivateChannel(dir, interaction.client, record);
    await summaryMessage(channel, record, botId);
    const assertAccess = await authorizeNewDecision(dir, interaction, record, guild, botId);
    // Remote reads must not hold the native modal's local state queue. A new
    // form or an expired nonce can supersede this decline while they wait.
    await updateState(dir, interaction.client, async (current, context) => {
      const latest = await readRecord(dir, record.nonce, current);
      const currentForm = formFor(current, interaction, id, options);
      if (currentForm.kind !== 'decline' || currentForm.applicationNonce !== record.nonce) throw problem('FORM_INVALID');
      if (latest.userId !== record.userId || latest.kind !== record.kind ||
          current.active[key] !== record.nonce || current.latest[key] !== record.nonce) throw problem('STATE_INVALID');
      verifyPrivate(interaction, latest, context.botId);
      if (latest.status !== 'pending') throw problem('APPLICATION_BUSY');
      assertAccess();
      ensureApplicationWorkflow(latest, now(options)); assertApplicationDecisionBudget(latest);
      latest.status = 'declining';
      latest.decision = { action: 'decline', actorId: interaction.user.id, at: now(options), reason: reason.trim() };
      // Persist the decision first. If consuming the form fails, recovery keeps
      // this exact decision and a replay cannot create another one.
      await saveRecord(dir, latest);
      applicationNonce = latest.nonce;
      delete current.forms[interaction.user.id];
    });
  });
  const record = await resumeRecord(dir, interaction.client, applicationNonce, options);
  await answer(interaction, 'The decision and reason have been saved. The private application is archived.\n\n' + description(record));
}
async function authorizeApplicationAccess(dir, interaction, record, administratorOnly = false, readOnly = false) {
  const { guild, botId } = await bound(dir, interaction.client);
  const staff = administratorOnly || interaction.user.id !== record.userId;
  const expectedClosed = finalStatus(record.status);
  const initial = await loadPrivateChannel(dir, interaction.client, record, true, readOnly);
  if (initial.closed !== expectedClosed) throw problem('PRIVATE_CHANNEL_CONFLICT');
  await summaryMessage(initial.channel, record, botId);
  let authority;
  if (staff) {
    authority = await assertCurrentAdministrator(guild, interaction.user.id);
    const refreshed = await loadPrivateChannel(dir, interaction.client, record, true, readOnly);
    if (refreshed.closed !== expectedClosed) throw problem('PRIVATE_CHANNEL_CONFLICT');
    await summaryMessage(refreshed.channel, record, botId);
  }
  const current = await loadPrivateChannel(dir, interaction.client, record, true, readOnly);
  if (current.closed !== expectedClosed) throw problem('PRIVATE_CHANNEL_CONFLICT');
  const assertAccess = () => { authority?.assertCurrent(); current.assertCurrent(); };
  assertAccess();
  return assertAccess;
}
async function submitFollowup(dir, interaction, id, options) {
  const initial = await bound(dir, interaction.client);
  const initialForm = formFor(initial.state, interaction, id, options);
  if (!['request_info', 'add_details'].includes(initialForm.kind)) throw problem('FORM_INVALID');
  const text = normalizeApplicationNote(interaction.fields.getTextInputValue('note'));
  await lock(dir + ':application:' + initialForm.applicationNonce, async () => {
    const { state, botId } = await bound(dir, interaction.client);
    const form = formFor(state, interaction, id, options);
    if (form.kind !== initialForm.kind || form.applicationNonce !== initialForm.applicationNonce) throw problem('FORM_INVALID');
    const record = await readRecord(dir, form.applicationNonce, state);
    verifyPrivate(interaction, record, botId);
    if (record.status !== 'pending') throw problem('APPLICATION_BUSY');
    const key = slot(record.userId, record.kind);
    if (state.active[key] !== record.nonce || state.latest[key] !== record.nonce) throw problem('STATE_INVALID');
    const assertAccess = await authorizeApplicationAccess(dir, interaction, record, form.kind === 'request_info');
    let updated;
    await updateState(dir, interaction.client, async (current, context) => {
      const currentForm = formFor(current, interaction, id, options);
      if (currentForm.kind !== form.kind || currentForm.applicationNonce !== record.nonce) throw problem('FORM_INVALID');
      updated = await readRecord(dir, record.nonce, current);
      verifyPrivate(interaction, updated, context.botId);
      if (updated.userId !== record.userId || updated.kind !== record.kind || current.active[key] !== record.nonce ||
          current.latest[key] !== record.nonce) throw problem('STATE_INVALID');
      if (updated.status !== 'pending') throw problem('APPLICATION_BUSY');
      assertAccess();
      appendApplicationEvent(updated, { id: 'f:' + id, kind: form.kind, actorId: interaction.user.id, at: now(options), text });
      // The immutable event is durable before consuming its form. A failed
      // second write cannot create another question or replace the saved text.
      await saveRecord(dir, updated);
      delete current.forms[interaction.user.id];
    });
    const { guild } = await bound(dir, interaction.client);
    await renderSummary(dir, interaction.client, updated, { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, guild) });
    await answer(interaction, form.kind === 'request_info'
      ? 'Your question is saved. The applicant can answer with Add Details; the full exchange appears in Application History.'
      : 'Your details are saved in Application History. You can upload screenshots or examples directly in this private channel.');
  });
}
async function changeAssignment(dir, interaction, id, action, options, acknowledgement) {
  return lock(dir + ':application:' + id, async () => {
    const ack = await acknowledgement; if (ack) throw ack;
    const { state, guild, botId } = await bound(dir, interaction.client);
    const record = await readRecord(dir, id, state);
    verifyPrivate(interaction, record, botId);
    if (!isAdmin(interaction, guild)) throw problem('ACTION_FORBIDDEN');
    if (record.status !== 'pending') throw problem('APPLICATION_BUSY');
    const key = slot(record.userId, record.kind);
    if (state.active[key] !== id || state.latest[key] !== id) throw problem('STATE_INVALID');
    const assertAccess = await authorizeApplicationAccess(dir, interaction, record, true);
    let updated; let alreadyHandled = false;
    await updateState(dir, interaction.client, async (current, context) => {
      updated = await readRecord(dir, id, current);
      verifyPrivate(interaction, updated, context.botId);
      if (updated.userId !== record.userId || updated.kind !== record.kind || current.active[key] !== id || current.latest[key] !== id) throw problem('STATE_INVALID');
      if (updated.status !== 'pending') throw problem('APPLICATION_BUSY');
      assertAccess();
      const workflow = ensureApplicationWorkflow(updated, now(options));
      if (workflow.lastActionId && BigInt(interaction.id) <= BigInt(workflow.lastActionId)) { alreadyHandled = true; return; }
      if (workflow.assigneeId && workflow.assigneeId !== interaction.user.id) throw problem('APPLICATION_CLAIM_CONFLICT');
      if (action === 'claim' ? !workflow.assigneeId : !!workflow.assigneeId) {
        appendApplicationEvent(updated, { id: 'i:' + interaction.id, kind: action === 'claim' ? 'claimed' : 'released',
          actorId: interaction.user.id, at: now(options), text: '' });
      }
      updated.workflow.lastActionId = interaction.id;
      assertApplicationDecisionBudget(updated);
      await saveRecord(dir, updated);
    });
    if (alreadyHandled) return answer(interaction, 'That assignment action was already handled. Please use the application’s current buttons.');
    if (renderPending(updated)) await renderSummary(dir, interaction.client, updated,
      { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, guild) });
    await answer(interaction, action === 'claim'
      ? 'You are assigned to review this application. Use Request Info if anything is missing.'
      : 'Your review assignment has been released. The application remains available to the team.');
  });
}
function historyView(state, interaction, id, options) {
  const view = state.historyViews?.[interaction.user.id];
  if (!view || view.nonce !== id || view.userId !== interaction.user.id || view.guildId !== interaction.guildId ||
      view.channelId !== interaction.channelId || !view.messageId || view.messageId !== interaction.message?.id ||
      view.expiresAt <= now(options) || !isOwnedInteractionReply(interaction.message, interaction.client.user.id, applicationHistoryIds(id))) throw problem('APPLICATION_VIEW_INVALID');
  return view;
}
function verifyHistorySnapshot(view, record, original = view) {
  if (view.applicationNonce !== record.nonce || record.guildId !== view.guildId || record.channelId !== view.channelId ||
      record.messageId !== view.sourceMessageId || view.entryCount > (record.workflow?.history.length || 0) ||
      (view.includeDecision && (!finalStatus(record.status) || view.decisionKey !== decisionKey(record))) ||
      ['applicationNonce', 'guildId', 'channelId', 'sourceMessageId', 'messageId', 'createdAt', 'expiresAt',
        'entryCount', 'includeDecision', 'decisionKey'].some(key => view[key] !== original[key])) throw problem('APPLICATION_VIEW_INVALID');
}
async function openHistory(dir, interaction, id, options, acknowledgement) {
  return lock(dir + ':application:' + id, async () => {
    const ack = await acknowledgement; if (ack) throw ack;
    const { state, guild, botId } = await bound(dir, interaction.client);
    const record = await readRecord(dir, id, state);
    verifyPrivate(interaction, record, botId);
    if (record.status !== 'pending' && !finalStatus(record.status)) throw problem('APPLICATION_BUSY');
    const assertAccess = await authorizeApplicationAccess(dir, interaction, record, false, true);
    const view = await updateState(dir, interaction.client, current => {
      assertAccess();
      current.historyViews ||= {};
      for (const [userId, saved] of Object.entries(current.historyViews)) if (saved.expiresAt <= now(options)) delete current.historyViews[userId];
      if (Object.keys(current.historyViews).length >= 500 && !current.historyViews[interaction.user.id]) throw problem('APPLICATION_LIMIT');
      const createdAt = now(options); const includeDecision = finalStatus(record.status);
      const value = { nonce: randomNonce(), applicationNonce: id, userId: interaction.user.id, guildId: record.guildId,
        channelId: record.channelId, sourceMessageId: record.messageId, messageId: null, createdAt, expiresAt: createdAt + FORM_TTL,
        page: 0, renderedPage: null, entryCount: record.workflow?.history.length || 0, includeDecision,
        decisionKey: includeDecision ? decisionKey(record) : null, lastActionId: null };
      current.historyViews[interaction.user.id] = value;
      return value;
    });
    const payload = buildApplicationHistory(record, view, { emojiIds: options.emojiIds ?? await readEmojiIds(dir, guild) });
    payload.flags = MessageFlags.IsComponentsV2;
    assertAccess();
    options.onHistoryEdit?.();
    const reply = await interaction.editReply(payload);
    if (!isOwnedInteractionReply(reply, botId, applicationHistoryIds(view.nonce)) || reply.channelId !== record.channelId ||
        (reply.guildId != null && reply.guildId !== record.guildId)) throw problem('APPLICATION_VIEW_INVALID');
    await updateState(dir, interaction.client, current => {
      const saved = current.historyViews?.[interaction.user.id];
      if (saved?.nonce !== view.nonce) throw problem('APPLICATION_VIEW_INVALID');
      saved.messageId = reply.id; saved.renderedPage = view.page;
    });
  });
}
async function navigateHistory(dir, interaction, id, action, options, acknowledgement) {
  return lock(dir + ':application-history:' + id, async () => {
    const ack = await acknowledgement; if (ack) throw ack;
    const initial = await bound(dir, interaction.client);
    const initialView = historyView(initial.state, interaction, id, options);
    return lock(dir + ':application:' + initialView.applicationNonce, async () => {
      const { state, guild } = await bound(dir, interaction.client);
      let view = historyView(state, interaction, id, options);
      if (view.applicationNonce !== initialView.applicationNonce) throw problem('APPLICATION_VIEW_INVALID');
      const record = await readRecord(dir, view.applicationNonce, state);
      verifyHistorySnapshot(view, record, initialView);
      if (record.status !== 'pending' && !finalStatus(record.status)) throw problem('APPLICATION_BUSY');
      const assertAccess = await authorizeApplicationAccess(dir, interaction, record, false, true);
      view = await updateState(dir, interaction.client, current => {
        const saved = historyView(current, interaction, id, options);
        verifyHistorySnapshot(saved, record, view);
        assertAccess();
        if (!saved.lastActionId || BigInt(interaction.id) > BigInt(saved.lastActionId)) {
          // A lost edit response leaves a saved page awaiting confirmation.
          // The next click repairs that page in place rather than skipping it.
          if (saved.page === saved.renderedPage) {
            const lastPage = saved.entryCount + (saved.includeDecision ? 1 : 0);
            saved.page = action === 'first' ? 0 : action === 'last' ? lastPage
              : action === 'next' ? Math.min(saved.page + 1, lastPage) : Math.max(saved.page - 1, 0);
          }
          saved.lastActionId = interaction.id;
        }
        return saved;
      });
      const payload = buildApplicationHistory(record, view, { emojiIds: options.emojiIds ?? await readEmojiIds(dir, guild) });
      payload.flags = MessageFlags.IsComponentsV2;
      assertAccess();
      options.onHistoryEdit?.();
      await interaction.editReply(payload);
      await updateState(dir, interaction.client, current => {
        const saved = historyView(current, interaction, id, options);
        if (saved.applicationNonce !== record.nonce || saved.page !== view.page || saved.lastActionId !== view.lastActionId) throw problem('APPLICATION_VIEW_INVALID');
        saved.renderedPage = view.page;
      });
    });
  });
}
async function discoverApplication(dir, interaction, id, kind, alreadyActive = false) {
  return lock(dir + ':application:' + id, async () => {
    const { state, guild, botId } = await bound(dir, interaction.client);
    const record = await readRecord(dir, id, state);
    if (record.userId !== interaction.user.id || record.kind !== kind) throw problem('STATE_INVALID');
    const heading = '**' + ROLE_NAMES[record.kind] + ':** ';
    if (!record.channelId || !record.messageId) return heading + 'Your application is saved and its private channel is still being prepared. Check My Applications again shortly.';
    try {
      const [category, initial] = await Promise.all([
        guild.channels.fetch(state.categoryId, { force: true }), guild.channels.fetch(record.channelId, { force: true }),
      ]);
      if (!category || !initial) throw problem('SAVED_CHANNEL_UNAVAILABLE');
      if (category.id !== state.categoryId || initial.id !== record.channelId) throw problem('PRIVATE_CHANNEL_CONFLICT');
      privateChannel(category, guild, botId, undefined, false, true);
      const validate = channel => {
        if (!channel) throw problem('SAVED_CHANNEL_UNAVAILABLE');
        if (channel.id !== record.channelId) throw problem('PRIVATE_CHANNEL_CONFLICT');
        try { return applicationChannel(channel, record, state, guild, botId, finalStatus(record.status), true); }
        catch (error) {
          if (!['approving', 'declining'].includes(record.status) || error.code !== 'PRIVATE_CHANNEL_CONFLICT') throw error;
          return applicationChannel(channel, record, state, guild, botId, true, true);
        }
      };
      validate(initial);
      await summaryMessage(initial, record, botId);
      validate(await guild.channels.fetch(record.channelId, { force: true }));
      return (alreadyActive && !finalStatus(record.status) ? 'You already have an application of this type in progress.\n\n' : '') + description(record);
    } catch (error) {
      const code = safeCode(error, EXTRA_CODES);
      return heading + (code === 'SAVED_CHANNEL_UNAVAILABLE' || Number(error?.code) === 10003
        ? 'The saved private channel is no longer available. Your application record is preserved. Ask a server administrator to check it.'
        : code === 'MESSAGE_UNAVAILABLE' ? 'The original application message is no longer available. Your application record is preserved. Ask a server administrator to check it.'
          : ['PRIVATE_CHANNEL_CONFLICT', 'MESSAGE_CONFLICT'].includes(code)
            ? 'The original private channel or message has changed and could not be verified. Your application is preserved. Ask a server administrator to check its privacy and original message.'
            : 'Your saved application could not be checked right now. No application was changed. Try My Applications again shortly.');
    }
  });
}
async function mine(dir, interaction) {
  const { state, botId } = await bound(dir, interaction.client);
  verifyPublic(interaction, state, botId);
  const rows = [];
  for (const kind of ['tester', 'creator']) {
    const id = state.latest[slot(interaction.user.id, kind)];
    if (!id) continue;
    rows.push(await discoverApplication(dir, interaction, id, kind));
  }
  await answer(interaction, rows.length ? '## 📂 Your Applications\n\n' + rows.join('\n\n')
    : 'You have not submitted an application yet. Choose **Apply for Tester** or **Apply as Creator** to get started.');
}
async function handleApplicationInteraction(interaction, options = {}) {
  const id = interaction?.customId;
  if (typeof id !== 'string' || !id.startsWith('pc:apply:')) return false;
  const button = interaction.isButton?.() === true;
  const modal = interaction.isModalSubmit?.() === true;
  if ((!button && !modal) || interaction.deferred || interaction.replied || interaction.user?.bot) return false;
  const privateRoute = button && ['approve', 'decline', 'claim', 'release', 'info', 'details', 'history']
    .find(action => id.startsWith(IDS[action]) && nonce(id.slice(IDS[action].length)));
  const viewRoute = button && ['first', 'previous', 'next', 'last']
    .find(action => id.startsWith(IDS[action]) && nonce(id.slice(IDS[action].length)));
  if ((privateRoute || viewRoute) && !snowflake(interaction.id)) return false;
  if (viewRoute && !isOwnedInteractionReply(interaction.message, interaction.client?.user?.id,
    applicationHistoryIds(id.slice(IDS[viewRoute].length)))) return false;
  let acknowledgementStarted = false;
  let acknowledgementConfirmed = false;
  let historyEditStarted = false;
  let auditCode = 'REQUEST_PROCESSED';
  try {
    const dir = dataDirectory(options);
    const formKind = button && [IDS.tester, IDS.creator].includes(id) ? (id === IDS.tester ? 'tester' : 'creator')
      : ({ decline: 'decline', info: 'request_info', details: 'add_details' })[privateRoute] || null;
    if (formKind) {
      const { form, current } = await openForm(dir, interaction, formKind, options,
        privateRoute ? id.slice(IDS[privateRoute].length) : null);
      // Only bounded local state precedes this one initial response.
      acknowledgementStarted = true;
      if (current) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        acknowledgementConfirmed = true;
        startReplyProgress(interaction);
        await answer(interaction, await discoverApplication(dir, interaction, current.nonce, formKind, true));
      } else await interaction.showModal(buildApplicationModal({ nonce: form.nonce, kind: formKind }));
      acknowledgementConfirmed = true;
    } else {
      acknowledgementStarted = true;
      const acknowledgement = (viewRoute ? interaction.deferUpdate() : interaction.deferReply({ flags: MessageFlags.Ephemeral })).then(() => {
        acknowledgementConfirmed = true;
        if (!viewRoute && privateRoute !== 'history') startReplyProgress(interaction);
        return null;
      }, error => error);
      // These queues are reserved before the independent ACK resolves. A slow
      // first response must not let a later assignment undo a newer action.
      if (viewRoute) {
        await navigateHistory(dir, interaction, id.slice(IDS[viewRoute].length), viewRoute,
          { ...options, onHistoryEdit: () => { historyEditStarted = true; } }, acknowledgement); return true;
      }
      if (privateRoute === 'history') {
        await openHistory(dir, interaction, id.slice(IDS.history.length),
          { ...options, onHistoryEdit: () => { historyEditStarted = true; } }, acknowledgement); return true;
      }
      if (['claim', 'release'].includes(privateRoute)) {
        await changeAssignment(dir, interaction, id.slice(IDS[privateRoute].length), privateRoute, options, acknowledgement); return true;
      }
      if (privateRoute === 'approve') {
        await approveApplication(dir, interaction, id.slice(IDS.approve.length), options, acknowledgement); return true;
      }
      const ack = await acknowledgement; if (ack) throw ack;
      if (button && id === IDS.mine) await mine(dir, interaction);
      else if (modal && id.startsWith(IDS.submit) && nonce(id.slice(IDS.submit.length))) {
        const formId = id.slice(IDS.submit.length);
        const { state } = await bound(dir, interaction.client);
        const form = formFor(state, interaction, formId, options);
        if (form.kind === 'decline') await declineApplication(dir, interaction, formId, options);
        else if (['request_info', 'add_details'].includes(form.kind)) await submitFollowup(dir, interaction, formId, options);
        else await submitApplication(dir, interaction, formId, options);
      } else throw problem('FORM_INVALID');
    }
  } catch (error) {
    // Transport failure does not prove that Discord rejected the initial ACK.
    // Never retry it or start a decision without confirmed acknowledgement.
    if ((acknowledgementStarted && !acknowledgementConfirmed) || historyEditStarted ||
        (interaction.replied && !replyProgress.get(interaction)?.shown)) return true;
    const code = safeCode(error, EXTRA_CODES);
    auditCode = code;
    const wording = code === 'STATE_INVALID' && [IDS.mine, IDS.tester, IDS.creator].includes(id)
      ? 'Your saved application reference could not be verified. No application was replaced or reset. Ask a server administrator to check it.'
      : {
      ACTION_FORBIDDEN: 'Only server administrators can review, claim or request information. Applicants can add details and read their own application history.',
      ADMIN_REQUIRED: 'You no longer have current server administrator access. No new review action was saved or private history released.',
      ADMIN_STATE_UNCERTAIN: 'Current administrator access could not be verified. No new review action was saved or private history released. Try again from the original application.',
      FORM_INVALID: 'This form or button no longer matches an active application. Open a fresh form using the original panel or your private application’s current buttons.',
      FORM_EXPIRED: 'This form expired. Open a fresh form using the original panel or your private application’s current buttons.',
      APPLICATION_ALREADY_PENDING: 'You already have a pending application of this type. Use My Applications to return to it.',
      APPLICATION_BUSY: 'This application already has a decision in progress or is archived.',
      APPLICATION_CLAIM_CONFLICT: 'Another administrator is assigned to this application. Only that reviewer can release their claim.',
      APPLICATION_HISTORY_LIMIT: 'This application’s recorded activity is full. Its history remains available and an administrator can still approve or decline.',
      APPLICATION_RECORD_CAPACITY: 'This application’s saved data needs administrator attention before another update. Its original form, notes and decision have been preserved.',
      APPLICATION_VIEW_INVALID: 'This history view has expired or no longer matches your private application. Open Application History again from the original application.',
      MISSING_PERMISSIONS: 'The bot lacks a required server or channel permission (MISSING_PERMISSIONS). A saved decision will not be discarded. Check Manage Roles and Manage Channels.',
      ROLE_HIERARCHY: 'The bot role must be above the Tester / Content Creator role (ROLE_HIERARCHY). The saved decision is retained for retry.',
      ROLE_NAME_CONFLICT: 'The application role is duplicated, managed, or has guild permissions (ROLE_NAME_CONFLICT). Use one safe role with that exact name. The decision is retained.',
      ROLE_ACCESS_CONFLICT: 'The application role has channel permission overrides (ROLE_ACCESS_CONFLICT). The bot will not grant private access. The saved decision is retained.',
      ROLE_GRANT_PENDING: 'The approval is saved, but Discord has not confirmed the role assignment (ROLE_GRANT_PENDING). Check the role hierarchy and retry from My Applications.',
    }[code] || 'This action could not finish yet. Saved applications and decisions will be retried automatically. Use My Applications to check the status. (' + code + ')';
    if (!interaction.replied || replyProgress.get(interaction)?.shown) await answer(interaction, wording).catch(() => {});
  } finally {
    await finishReplyProgress(interaction);
    replyProgress.delete(interaction);
    if (acknowledgementConfirmed && typeof options.audit === 'function') {
      await Promise.resolve().then(() => options.audit({ code: auditCode })).catch(() => {});
    }
  }
  return true;
}

module.exports = { provisionApplications, handleApplicationInteraction };

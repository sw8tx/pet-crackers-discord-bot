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
  loadLayout, isOwnedMessage, fetchOwnedMessage, findOwnedMessage, ensurePublicPanel,
} = require('./community-core.cjs');
const {
  APPLICATION_VERSION: VERSION, APPLICATION_IDS: IDS, APPLICATION_LIMITS: LIMITS,
  APPLICATION_FIELDS: FIELDS, ROLE_NAMES, buildApplicationPanel, buildApplicationModal,
  buildApplicationSummary, buildApplicationStatus, privateIds,
} = require('./application-content.cjs');

const PANEL_IDS = [IDS.tester, IDS.creator, IDS.mine];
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
  'ADMIN_REQUIRED', 'ADMIN_STATE_UNCERTAIN'];
const finalStatus = status => ['approved', 'declined'].includes(status);
const recordPath = (dir, id) => {
  if (!nonce(id)) throw problem('STATE_INVALID');
  return path.join(dir, 'applications', 'records', id + '.json');
};
const indexPath = dir => path.join(dir, 'applications.json');
const slot = (userId, kind) => userId + ':' + kind;
const validSlot = value => typeof value === 'string' && /^[0-9]{16,22}:(tester|creator)$/.test(value);
const nullableId = value => value === null || snowflake(value);
const timestamp = value => Number.isSafeInteger(value) && value >= 0;
const randomNonce = () => crypto.randomBytes(12).toString('hex');
const definitelyRejected = error => [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(error?.status);

function validForm(form) {
  return object(form) && nonce(form.nonce) && snowflake(form.userId) && snowflake(form.guildId) &&
    snowflake(form.channelId) && snowflake(form.messageId) && timestamp(form.expiresAt) &&
    (['tester', 'creator'].includes(form.kind) ? form.applicationNonce === null
      : form.kind === 'decline' && nonce(form.applicationNonce));
}
function validateState(state) {
  if (!object(state) || state.schema !== 1 || state.version !== VERSION || !snowflake(state.guildId) ||
      !snowflake(state.channelId) || !snowflake(state.messageId) || !nullableId(state.categoryId) ||
      typeof state.categoryAttempted !== 'boolean' || (state.categoryId && !state.categoryAttempted) ||
      !object(state.roleIds) || !object(state.roleAttempted) || !object(state.active) || !object(state.latest) || !object(state.forms) ||
      (state.scanAfter !== null && !nonce(state.scanAfter))) throw problem('STATE_INVALID');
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
  return record;
}
async function readRecord(dir, id, state) {
  const record = await readJson(recordPath(dir, id), 32768);
  return validateRecord(record, id, state);
}
async function saveRecord(dir, record) { await writeJson(recordPath(dir, record.nonce), record); }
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
      interaction.message?.id !== state.messageId || !isOwnedMessage(interaction.message, botId, PANEL_IDS)) throw problem('FORM_INVALID');
}
function verifyPrivate(interaction, record, botId) {
  if (interaction.guildId !== record.guildId || interaction.channelId !== record.channelId ||
      interaction.message?.id !== record.messageId || !isOwnedMessage(interaction.message, botId, privateIds(record.nonce))) throw problem('FORM_INVALID');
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
  return record.messageId ? fetchOwnedMessage(channel, record.messageId, botId, privateIds(record.nonce))
    : findOwnedMessage(channel, botId, privateIds(record.nonce));
}
async function createSummary(dir, client, record, channel) {
  let message = await summaryMessage(channel, record, client.user.id);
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
      message = await channel.send({ ...buildApplicationSummary({ ...record, status: 'pending' }), nonce: record.nonce, enforceNonce: true });
    } catch (error) {
      if (definitelyRejected(error)) { record.messageAttempted = false; await saveRecord(dir, record); }
      throw error;
    }
  }
  if (!isOwnedMessage(message, client.user.id, privateIds(record.nonce))) throw problem('MESSAGE_CONFLICT');
  record.messageId = message.id;
  record.status = 'pending';
  await saveRecord(dir, record);
}
async function loadPrivateChannel(dir, client, record, mayBeArchived = false) {
  const { state, guild, botId } = await bound(dir, client);
  await botPermissions(guild);
  const all = await freshChannels(guild, state.channelId, false);
  if (!all.has(state.categoryId) || !all.has(record.channelId)) throw problem('SAVED_CHANNEL_UNAVAILABLE');
  privateChannel(all.get(state.categoryId), guild, botId);
  const channel = all.get(record.channelId);
  let closed = false;
  try { applicationChannel(channel, record, state, guild, botId); }
  catch (error) {
    if (!mayBeArchived || error.code !== 'PRIVATE_CHANNEL_CONFLICT') throw error;
    applicationChannel(channel, record, state, guild, botId, true);
    closed = true;
  }
  return { channel, closed, guild };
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
async function archiveDecision(dir, client, record) {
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
  const edited = await message.edit(buildApplicationSummary({ ...record, status: targetStatus }));
  if (edited.id !== record.messageId || !isOwnedMessage(edited, client.user.id, privateIds(record.nonce))) throw problem('MESSAGE_CONFLICT');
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
    const { state } = await bound(dir, client);
    const record = await readRecord(dir, id, state);
    if (!finalStatus(record.status) && state.active[slot(record.userId, record.kind)] !== id) throw problem('STATE_INVALID');
    if (record.status === 'preparing') {
      const channel = await ensureChannel(dir, client, record);
      await createSummary(dir, client, record, channel);
    } else if (record.status === 'approving') {
      // Check privacy and the original summary before making any member change.
      const { channel } = await loadPrivateChannel(dir, client, record, true);
      await summaryMessage(channel, record, client.user.id);
      await loadPrivateChannel(dir, client, record, true);
      await grantRole(dir, client, record, options);
      await archiveDecision(dir, client, record);
    } else if (record.status === 'declining') await archiveDecision(dir, client, record);
    if (finalStatus(record.status)) await releaseSlot(dir, client, record);
    return record;
  });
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
          version: VERSION, payload: buildApplicationPanel({ emojiIds }), expectedIds: PANEL_IDS, now: options.now });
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
      await updateState(dir, client, current => {
        for (const [userId, form] of Object.entries(current.forms)) if (form.expiresAt <= now(options)) delete current.forms[userId];
      });
      if (!result.code) result.status = 'complete';
    } catch (error) { result.code ||= safeCode(error, EXTRA_CODES); }
    await writeJson(path.join(dir, 'applications-status.json'), { ...result, updatedAt: new Date(now(options)).toISOString() }).catch(() => {});
    return result;
  });
}
async function answer(interaction, content) {
  const payload = buildApplicationStatus(content);
  if (interaction.deferred) { payload.flags = MessageFlags.IsComponentsV2; await interaction.editReply(payload); }
  else await interaction.reply(payload);
}
function description(record) {
  const status = ({ preparing: 'Preparing your private channel', pending: 'Pending review', approving: 'Approval in progress',
    declining: 'Decision in progress', approved: 'Approved', declined: 'Declined' })[record.status];
  return '**' + ROLE_NAMES[record.kind] + ':** ' + status + (record.channelId ? '\n<#' + record.channelId + '>' : ' — check again shortly.');
}
async function openForm(dir, interaction, kind, options, applicationNonce = null) {
  let form;
  let current;
  await updateState(dir, interaction.client, async (state, { guild, botId }) => {
    if (!snowflake(interaction.user?.id) || interaction.user.id === botId) throw problem('FORM_INVALID');
    if (kind === 'decline') {
      const record = await readRecord(dir, applicationNonce, state);
      verifyPrivate(interaction, record, botId);
      if (!isAdmin(interaction, guild)) throw problem('ACTION_FORBIDDEN');
      if (record.status !== 'pending') throw problem('APPLICATION_BUSY');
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
    const prior = await readJson(recordPath(dir, id), 32768);
    if (prior) {
      const saved = validateRecord(prior, id, state);
      if (saved.userId !== form.userId || saved.kind !== form.kind || saved.status !== 'preparing' ||
        JSON.stringify(saved.fields) !== JSON.stringify(fields)) throw problem('FORM_INVALID');
    } else await saveRecord(dir, { schema: 1, version: VERSION, nonce: id, guildId: state.guildId, sourceChannelId: state.channelId,
      userId: form.userId, kind: form.kind, fields, createdAt: now(options), status: 'preparing', channelId: null,
      messageId: null, channelAttempted: false, messageAttempted: false, decision: null, roleGrantedAt: null });
    // The form consumption and active-slot reservation are one atomic write.
    // No Discord mutation happens before both the form and index are durable.
    state.active[key] = id;
    state.latest[key] = id;
    delete state.forms[interaction.user.id];
  });
  const record = await resumeRecord(dir, interaction.client, id, options);
  await answer(interaction, 'Your application has been submitted privately.\n\n' + description(record));
}
async function approveApplication(dir, interaction, id, options) {
  let existing;
  await lock(dir + ':application:' + id, async () => {
    const { state, guild, botId } = await bound(dir, interaction.client);
    const record = await readRecord(dir, id, state);
    verifyPrivate(interaction, record, botId);
    if (record.status !== 'pending') { existing = record; return; }
    if (!isAdmin(interaction, guild)) throw problem('ACTION_FORBIDDEN');
    if (state.active[slot(record.userId, record.kind)] !== id) throw problem('STATE_INVALID');
    const { channel } = await loadPrivateChannel(dir, interaction.client, record);
    await summaryMessage(channel, record, botId);
    await authorizeNewDecision(dir, interaction, record, guild, botId);
    record.status = 'approving';
    record.decision = { action: 'approve', actorId: interaction.user.id, at: now(options), reason: '' };
    await saveRecord(dir, record);
  });
  if (existing && existing.status !== 'approving') return answer(interaction, 'This application already has a decision in progress or is archived.\n\n' + description(existing));
  const record = await resumeRecord(dir, interaction.client, id, options);
  await answer(interaction, 'Application approved. The matching Discord role has been confirmed and the channel is archived.\n\n' + description(record));
}
async function authorizeNewDecision(dir, interaction, record, guild, botId) {
  await assertCurrentAdministrator(guild, interaction.user.id);
  // The member lookup is another network wait. Verify the exact private
  // surface again before saving a new decision based on its content.
  const { channel } = await loadPrivateChannel(dir, interaction.client, record);
  await summaryMessage(channel, record, botId);
  // A final summary read can itself outlive a privacy or destination change.
  // Do not save a new approval/decline against that earlier channel snapshot.
  await loadPrivateChannel(dir, interaction.client, record);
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
    await authorizeNewDecision(dir, interaction, record, guild, botId);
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
      await fetchOwnedMessage(initial, record.messageId, botId, privateIds(record.nonce));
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
  if ((!button && !modal) || interaction.deferred || interaction.replied) return false;
  let acknowledgementStarted = false;
  let acknowledgementConfirmed = false;
  try {
    const dir = dataDirectory(options);
    const formKind = button && [IDS.tester, IDS.creator].includes(id) ? (id === IDS.tester ? 'tester' : 'creator')
      : button && id.startsWith(IDS.decline) && nonce(id.slice(IDS.decline.length)) ? 'decline' : null;
    if (formKind) {
      const { form, current } = await openForm(dir, interaction, formKind, options,
        formKind === 'decline' ? id.slice(IDS.decline.length) : null);
      // Only bounded local state precedes this one initial response.
      acknowledgementStarted = true;
      if (current) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        acknowledgementConfirmed = true;
        await answer(interaction, await discoverApplication(dir, interaction, current.nonce, formKind, true));
      } else await interaction.showModal(buildApplicationModal({ nonce: form.nonce, kind: formKind }));
      acknowledgementConfirmed = true;
    } else {
      acknowledgementStarted = true;
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      acknowledgementConfirmed = true;
      if (button && id === IDS.mine) await mine(dir, interaction);
      else if (button && id.startsWith(IDS.approve) && nonce(id.slice(IDS.approve.length))) {
        await approveApplication(dir, interaction, id.slice(IDS.approve.length), options);
      } else if (modal && id.startsWith(IDS.submit) && nonce(id.slice(IDS.submit.length))) {
        const formId = id.slice(IDS.submit.length);
        const { state } = await bound(dir, interaction.client);
        const form = formFor(state, interaction, formId, options);
        if (form.kind === 'decline') await declineApplication(dir, interaction, formId, options);
        else await submitApplication(dir, interaction, formId, options);
      } else throw problem('FORM_INVALID');
    }
  } catch (error) {
    // Transport failure does not prove that Discord rejected the initial ACK.
    // Never retry it or start a decision without confirmed acknowledgement.
    if ((acknowledgementStarted && !acknowledgementConfirmed) || interaction.replied) return true;
    const code = safeCode(error, EXTRA_CODES);
    const wording = code === 'STATE_INVALID' && [IDS.mine, IDS.tester, IDS.creator].includes(id)
      ? 'Your saved application reference could not be verified. No application was replaced or reset. Ask a server administrator to check it.'
      : {
      ACTION_FORBIDDEN: 'Only server administrators can review applications.',
      ADMIN_REQUIRED: 'You no longer have current server administrator access. No new application decision was saved.',
      ADMIN_STATE_UNCERTAIN: 'Current administrator access could not be verified. No new application decision was saved. Try again from the original application.',
      FORM_INVALID: 'This form or button no longer matches an active application. Open a fresh form from the application panel.',
      FORM_EXPIRED: 'This form expired. Open a fresh form from the application panel.',
      APPLICATION_ALREADY_PENDING: 'You already have a pending application of this type. Use My Applications to return to it.',
      APPLICATION_BUSY: 'This application already has a decision in progress or is archived.',
    }[code] || 'This action could not finish yet. Saved applications and decisions will be retried automatically. Use My Applications to check the status. (' + code + ')';
    if (!interaction.replied) await answer(interaction, wording).catch(() => {});
  }
  return true;
}

module.exports = { provisionApplications, handleApplicationInteraction };

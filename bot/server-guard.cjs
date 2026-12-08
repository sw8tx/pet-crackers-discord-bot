'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { AutoModerationActionType, AutoModerationRuleEventType, AutoModerationRuleTriggerType,
  ChannelType, MessageFlags, MessageType, OverwriteType, PermissionFlagsBits: P } = require('discord.js');
const { dataDirectory, readJson, writeJson, lock, problem, safeCode, snowflake, nonce, object, now,
  loadLayout, isOwnedMessage, fetchOwnedMessage, findOwnedMessage } = require('./community-core.cjs');
const { GUARD_VERSION: VERSION, GUARD_IDS: IDS, caseIds, buildGuardPanel, buildGuardHelp, buildGuardCase, buildGuardStatus } = require('./guard-content.cjs');
const { readEmojiIds } = require('./community-theme.cjs');
const { assertCurrentAdministrator } = require('./admin-authority.cjs');

const READ = P.ViewChannel | P.ReadMessageHistory;
const THREADS = P.CreatePublicThreads | P.CreatePrivateThreads | P.SendMessagesInThreads;
const WRITE = P.SendMessages | P.AttachFiles | P.EmbedLinks | P.MentionEveryone;
const BOT = READ | P.SendMessages | P.ManageChannels;
const CHANNELS = Object.freeze({ category: 'Server Safety', trap: '⛔・do-not-interact', log: 'security-log' });
const COALESCE_MS = 60_000;
const TIMEOUT_MS = 10 * 60_000;
const MAX_CASES = 2000;
const MAX_RECORD_BYTES = 8 * 1024 * 1024;
const MENTION_RULE_NAME = 'Pet Crackers · Mention Safety';
const MENTION_BLOCK_MESSAGE = 'Please use no more than 8 unique user or role mentions in one message.';
const EXTRA_CODES = ['GUARD_PENDING', 'GUARD_CAPACITY', 'GUARD_CHANNEL_CONFLICT', 'GUARD_CHANNEL_CREATE_UNCERTAIN',
  'GUARD_ACTION_FORBIDDEN', 'GUARD_SOURCE_INVALID', 'GUARD_MEMBER_UNAVAILABLE', 'GUARD_ROLE_HIERARCHY',
  'GUARD_EXISTING_TIMEOUT', 'GUARD_ACTION_PENDING', 'GUARD_ACTION_ALREADY_USED', 'GUARD_TIMEOUT_UNCERTAIN',
  'GUARD_AUTOMOD_UNAVAILABLE', 'GUARD_AUTOMOD_CONFLICT', 'GUARD_AUTOMOD_CREATE_UNCERTAIN'];
const filename = dir => path.join(dir, 'server-guard.json');
const queue = dir => dir + ':server-guard';
const randomNonce = () => crypto.randomBytes(12).toString('hex');
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
const nullableId = value => value === null || snowflake(value);
const rejected = error => [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(error?.status);
const marker = (state, kind) => 'Pet Crackers server safety ' + state.installNonce + ' | ' + kind;

function validateState(state, context) {
  if (!object(state) || state.schema !== 1 || state.version !== VERSION || !snowflake(state.guildId) || !snowflake(state.botId) ||
      !nonce(state.installNonce) || !timestamp(state.activatedAt) || !object(state.channels) || !object(state.attempted) ||
      !Object.keys(CHANNELS).every(key => nullableId(state.channels[key]) && typeof state.attempted[key] === 'boolean' &&
        (!state.channels[key] || state.attempted[key])) || Object.keys(state.channels).length !== 3 || Object.keys(state.attempted).length !== 3 ||
      !object(state.panel) || !nullableId(state.panel.messageId) || !nonce(state.panel.nonce) || typeof state.panel.attempted !== 'boolean' ||
      (state.panel.hash !== null && !/^[a-f0-9]{64}$/.test(state.panel.hash)) || !object(state.members) || !object(state.cases) ||
      Object.keys(state.cases).length > MAX_CASES || Object.keys(state.members).length > MAX_CASES ||
      (state.scanAfter !== null && !nonce(state.scanAfter))) throw problem('STATE_INVALID');
  if (!object(state.mentionRule) || !['pending', 'owned', 'external'].includes(state.mentionRule.mode) ||
      !nullableId(state.mentionRule.id) || typeof state.mentionRule.attempted !== 'boolean' ||
      (state.mentionRule.mode !== 'pending' && !state.mentionRule.id) ||
      (state.mentionRule.mode === 'pending' && state.mentionRule.id) ||
      (state.mentionRule.mode === 'owned' && !state.mentionRule.attempted) ||
      (state.mentionRule.mode === 'external' && state.mentionRule.attempted)) throw problem('STATE_INVALID');
  if (state.guildId !== context.guild.id || state.botId !== context.botId) throw problem('GUILD_BINDING_CONFLICT');
  for (const [userId, member] of Object.entries(state.members)) {
    if (!snowflake(userId) || !object(member) || !snowflake(member.lastMessageId) || !nonce(member.caseId) ||
        state.cases[member.caseId]?.userId !== userId) throw problem('STATE_INVALID');
  }
  for (const [id, record] of Object.entries(state.cases)) {
    if (!nonce(id) || !object(record) || record.nonce !== id || record.guildId !== state.guildId || record.trapId !== state.channels.trap ||
        !snowflake(record.userId) || !snowflake(record.firstMessageId) || !snowflake(record.lastMessageId) || !timestamp(record.createdAt) ||
        !timestamp(record.lastAt) || !Number.isSafeInteger(record.count) || record.count < 1 || record.count > 1_000_000 ||
        !['review', 'dismissed', 'timed_out', 'cleared', 'expired', 'unconfirmed'].includes(record.stage) ||
        !nullableId(record.messageId) || typeof record.messageAttempted !== 'boolean' || (record.messageId && !record.messageAttempted) ||
        typeof record.unavailable !== 'boolean' || (record.unavailable && !record.messageId) || typeof record.timeoutAttempted !== 'boolean' ||
        !nullableId(record.lastActorId) || !nullableId(record.lastInteractionId) ||
        (record.timeoutUntil !== null && !timestamp(record.timeoutUntil)) ||
        (record.timeoutActorId !== null && !snowflake(record.timeoutActorId)) ||
        (record.requestUntil !== undefined && !timestamp(record.requestUntil)) ||
        ![null, 'existing_timeout', 'uncertain', 'rejected', 'reviewer_changed', 'request_expired',
          'uncertain_expired', 'clear_expired', 'clear_unconfirmed', 'already_cleared'].includes(record.notice) ||
        !Number.isSafeInteger(record.revision) || record.revision < 0 ||
        (record.renderedRevision !== null && (!Number.isSafeInteger(record.renderedRevision) || record.renderedRevision < 0 || record.renderedRevision > record.revision))) throw problem('STATE_INVALID');
    if (record.action !== null && (!object(record.action) || !['timeout', 'clear'].includes(record.action.kind) ||
        !snowflake(record.action.actorId) || !snowflake(record.action.interactionId) || !timestamp(record.action.at) ||
        !timestamp(record.action.until) || typeof record.action.attempted !== 'boolean')) throw problem('STATE_INVALID');
    const confirmedTimeout = ['timed_out', 'cleared', 'expired'].includes(record.stage);
    if (confirmedTimeout && (!record.timeoutAttempted || !timestamp(record.timeoutUntil) || !snowflake(record.timeoutActorId))) throw problem('STATE_INVALID');
    // Review/dismissal metadata cannot establish ownership of a timeout set by
    // someone else. Never let a damaged stage or attempt marker authorize clear.
    if (!confirmedTimeout && (record.timeoutUntil !== null || record.timeoutActorId !== null)) throw problem('STATE_INVALID');
    if (record.action !== null) {
      const action = record.action;
      // Recovery may resume a saved action, but damaged fields must never turn
      // a completed decision into a new request or change its fixed deadline.
      if (!record.messageId || !record.timeoutAttempted || action.actorId !== record.lastActorId ||
          action.interactionId !== record.lastInteractionId || action.at >= action.until) throw problem('STATE_INVALID');
      if (action.kind === 'timeout' && (record.stage !== 'review' || record.timeoutUntil !== null ||
          record.timeoutActorId !== null || action.until !== Math.floor((action.at + TIMEOUT_MS) / 1000) * 1000)) throw problem('STATE_INVALID');
      if (action.kind === 'clear' && (record.stage !== 'timed_out' || action.until !== record.timeoutUntil)) throw problem('STATE_INVALID');
    }
    if (record.stage === 'unconfirmed' && (record.action !== null || !record.timeoutAttempted ||
        record.timeoutUntil !== null || record.timeoutActorId !== null || !timestamp(record.requestUntil) ||
        record.notice !== 'uncertain_expired')) throw problem('STATE_INVALID');
  }
  return state;
}
async function bound(client, dir, initialize = false, options = {}) {
  const context = await loadLayout(client, dir);
  let state = await readJson(filename(dir), MAX_RECORD_BYTES);
  if (!state) {
    if (!initialize) throw problem('GUARD_PENDING');
    state = { schema: 1, version: VERSION, guildId: context.guild.id, botId: context.botId,
      installNonce: randomNonce(), activatedAt: now(options), channels: { category: null, trap: null, log: null },
      attempted: { category: false, trap: false, log: false }, panel: { messageId: null, nonce: randomNonce(), attempted: false, hash: null },
      mentionRule: { mode: 'pending', id: null, attempted: false }, members: {}, cases: {}, scanAfter: null };
    await writeJson(filename(dir), state);
  }
  validateState(state, context);
  return { ...context, state };
}
async function save(dir, state) { await writeJson(filename(dir), state); }
function overwrites(guildId, botId, kind) {
  return [
    { id: guildId, type: OverwriteType.Role, allow: kind === 'log' ? 0n : READ | (kind === 'trap' ? P.SendMessages : 0n),
      deny: kind === 'log' ? P.ViewChannel : THREADS | (kind === 'trap' ? WRITE & ~P.SendMessages : WRITE) },
    { id: botId, type: OverwriteType.Member, allow: BOT, deny: 0n },
  ];
}
function assertChannel(channel, context, kind) {
  const { guild, botId, state } = context;
  if (!channel || !snowflake(channel.id) || channel.guildId !== guild.id ||
      channel.type !== (kind === 'category' ? ChannelType.GuildCategory : ChannelType.GuildText) ||
      (kind !== 'category' && (channel.parentId !== state.channels.category || channel.topic !== marker(state, kind)))) throw problem('GUARD_CHANNEL_CONFLICT');
  const wanted = overwrites(guild.id, botId, kind);
  const current = channel.permissionOverwrites?.cache;
  if (!current || current.size !== wanted.length) throw problem('GUARD_CHANNEL_CONFLICT');
  for (const item of wanted) {
    const actual = current.get(item.id);
    if (!actual || actual.type !== item.type || actual.allow?.bitfield !== item.allow || actual.deny?.bitfield !== item.deny) throw problem('GUARD_CHANNEL_CONFLICT');
  }
  const visible = channel.permissionsFor(guild.roles.everyone)?.has(P.ViewChannel);
  if (kind === 'log' ? visible !== false : visible !== true) throw problem('GUARD_CHANNEL_CONFLICT');
  if (![P.ViewChannel, P.ReadMessageHistory, P.SendMessages].every(bit => channel.permissionsFor(guild.members.me)?.has(bit))) throw problem('MISSING_PERMISSIONS');
  return channel;
}
async function freshChannels(context) {
  const channels = await context.guild.channels.fetch();
  if (!channels || typeof channels.values !== 'function') throw problem('GUARD_CHANNEL_CONFLICT');
  for (const channel of channels.values()) if (!snowflake(channel?.id) || channel.guildId !== context.guild.id) throw problem('GUARD_CHANNEL_CONFLICT');
  return channels;
}
async function ensureChannels(dir, context) {
  const { guild, botId, state } = context;
  const me = await guild.members.fetchMe({ force: true });
  if (!me || me.id !== botId || ![P.ManageChannels, P.ManageRoles, P.ViewChannel, P.ReadMessageHistory, P.SendMessages,
    P.AttachFiles, P.EmbedLinks, P.MentionEveryone, P.CreatePublicThreads, P.CreatePrivateThreads, P.SendMessagesInThreads].every(bit => me.permissions?.has(bit))) throw problem('MISSING_PERMISSIONS');
  let channels = await freshChannels(context);
  // Preflight every unsaved name before making any change. Never take over an
  // existing channel merely because its name resembles the new safety area.
  for (const kind of Object.keys(CHANNELS)) {
    if (!state.channels[kind] && !state.attempted[kind] && [...channels.values()].some(channel => channel.name === CHANNELS[kind])) throw problem('GUARD_CHANNEL_CONFLICT');
  }
  for (const kind of Object.keys(CHANNELS)) {
    if (state.channels[kind]) {
      if (!channels.has(state.channels[kind])) throw problem('SAVED_CHANNEL_UNAVAILABLE');
      assertChannel(channels.get(state.channels[kind]), context, kind);
      continue;
    }
    const matches = [...channels.values()].filter(channel => kind === 'category' ? channel.name === CHANNELS[kind] : channel.topic === marker(state, kind));
    if (matches.length > 1 || (matches.length && !state.attempted[kind])) throw problem('GUARD_CHANNEL_CONFLICT');
    let channel = matches[0];
    if (!channel) {
      if (state.attempted[kind]) throw problem('GUARD_CHANNEL_CREATE_UNCERTAIN');
      state.attempted[kind] = true;
      await save(dir, state);
      try {
        channel = await guild.channels.create({ name: CHANNELS[kind],
          type: kind === 'category' ? ChannelType.GuildCategory : ChannelType.GuildText,
          ...(kind === 'category' ? {} : { parent: state.channels.category, topic: marker(state, kind), rateLimitPerUser: kind === 'trap' ? 60 : 0 }),
          permissionOverwrites: overwrites(guild.id, botId, kind), reason: 'Requested Pet Crackers server safety area' });
      } catch (error) {
        if (rejected(error)) { state.attempted[kind] = false; await save(dir, state); }
        throw error;
      }
    }
    assertChannel(channel, context, kind);
    state.channels[kind] = channel.id;
    await save(dir, state);
    channels = await freshChannels(context);
  }
  return channels;
}
async function getChannels(context) {
  if (!Object.values(context.state.channels).every(snowflake)) throw problem('GUARD_PENDING');
  const channels = await freshChannels(context);
  for (const kind of Object.keys(CHANNELS)) {
    if (!channels.has(context.state.channels[kind])) throw problem('SAVED_CHANNEL_UNAVAILABLE');
    assertChannel(channels.get(context.state.channels[kind]), context, kind);
  }
  return { trap: channels.get(context.state.channels.trap), log: channels.get(context.state.channels.log) };
}
function exactMentionRule(rule, context) {
  const metadata = rule?.triggerMetadata;
  return rule && snowflake(rule.id) && rule.guild?.id === context.guild.id && rule.creatorId === context.botId &&
    rule.name === MENTION_RULE_NAME && rule.eventType === AutoModerationRuleEventType.MessageSend &&
    rule.triggerType === AutoModerationRuleTriggerType.MentionSpam && rule.enabled === true &&
    metadata?.mentionTotalLimit === 8 && metadata.mentionRaidProtectionEnabled === false &&
    ['keywordFilter', 'regexPatterns', 'presets', 'allowList'].every(key => Array.isArray(metadata[key]) && !metadata[key].length) &&
    rule.exemptRoles?.size === 0 && rule.exemptChannels?.size === 0 && rule.actions?.length === 1 &&
    rule.actions[0].type === AutoModerationActionType.BlockMessage && rule.actions[0].metadata?.customMessage === MENTION_BLOCK_MESSAGE &&
    rule.actions[0].metadata.channelId == null && rule.actions[0].metadata.durationSeconds == null;
}
async function ensureMentionRule(dir, context) {
  const { guild, botId, state } = context;
  const me = await guild.members.fetchMe({ force: true });
  // This optional native rule must not stop honeypot review when the bot lacks
  // Manage Server. It never needs a privileged gateway intent or message text.
  if (!me?.permissions?.has(P.ManageGuild) || !guild.autoModerationRules?.fetch) return 'permission_required';
  const rules = await guild.autoModerationRules.fetch({ cache: false });
  if (!rules || typeof rules.values !== 'function') throw problem('GUARD_AUTOMOD_UNAVAILABLE');
  for (const rule of rules.values()) if (!snowflake(rule?.id) || rule.guild?.id !== guild.id) throw problem('GUARD_AUTOMOD_UNAVAILABLE');
  const saved = state.mentionRule;
  if (saved.id) {
    const rule = rules.get(saved.id);
    if (!rule) return saved.mode === 'owned' ? 'removed_by_staff' : 'external_rule_removed';
    // Staff may rename, disable or tune the rule after installation. Observe
    // that change without overwriting it or silently creating a replacement.
    if (saved.mode === 'external') return rule.enabled ? 'existing_rule_preserved' : 'existing_rule_disabled';
    return exactMentionRule(rule, context) ? 'active' : 'changed_by_staff';
  }
  const mentions = [...rules.values()].filter(rule => rule.triggerType === AutoModerationRuleTriggerType.MentionSpam);
  if (mentions.length > 1) throw problem('GUARD_AUTOMOD_CONFLICT');
  if (!saved.attempted && mentions.length) {
    saved.id = mentions[0].id; saved.mode = 'external'; await save(dir, state);
    return mentions[0].enabled ? 'existing_rule_preserved' : 'existing_rule_disabled';
  }
  const matches = [...rules.values()].filter(rule => rule.name === MENTION_RULE_NAME && rule.creatorId === botId);
  let rule;
  if (saved.attempted) {
    if (matches.length > 1 || (matches.length && !exactMentionRule(matches[0], context))) throw problem('GUARD_AUTOMOD_CONFLICT');
    rule = matches[0];
    if (!rule) throw problem('GUARD_AUTOMOD_CREATE_UNCERTAIN');
  } else {
    if ([...rules.values()].some(item => item.name === MENTION_RULE_NAME)) throw problem('GUARD_AUTOMOD_CONFLICT');
    saved.attempted = true;
    await save(dir, state);
    try {
      rule = await guild.autoModerationRules.create({ name: MENTION_RULE_NAME,
        eventType: AutoModerationRuleEventType.MessageSend, triggerType: AutoModerationRuleTriggerType.MentionSpam,
        triggerMetadata: { mentionTotalLimit: 8, mentionRaidProtectionEnabled: false },
        actions: [{ type: AutoModerationActionType.BlockMessage, metadata: { customMessage: MENTION_BLOCK_MESSAGE } }],
        enabled: true, exemptRoles: [], exemptChannels: [], reason: 'Requested Pet Crackers mention-spam protection' });
    } catch (error) {
      if (rejected(error)) { saved.attempted = false; await save(dir, state); }
      throw error;
    }
    if (!exactMentionRule(rule, context)) throw problem('GUARD_AUTOMOD_CONFLICT');
  }
  saved.id = rule.id; saved.mode = 'owned'; await save(dir, state);
  return 'active';
}
async function panel(dir, context, trap, options) {
  const { state, botId, layout } = context;
  const payload = buildGuardPanel({ generalId: layout.channelIds.general, emojiIds: options.emojiIds });
  const hash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  let message = state.panel.messageId ? await fetchOwnedMessage(trap, state.panel.messageId, botId, [IDS.about])
    : state.panel.attempted ? await findOwnedMessage(trap, botId, [IDS.about]) : null;
  if (!message) {
    if (state.panel.attempted) throw problem('MESSAGE_CREATE_UNCERTAIN');
    state.panel.attempted = true;
    await save(dir, state);
    try { message = await trap.send({ ...payload, nonce: state.panel.nonce, enforceNonce: true }); }
    catch (error) {
      if (rejected(error)) { state.panel.attempted = false; await save(dir, state); }
      throw error;
    }
    if (!isOwnedMessage(message, botId, [IDS.about])) throw problem('MESSAGE_CONFLICT');
    state.panel.messageId = message.id;
    state.panel.hash = hash;
    await save(dir, state);
    return { created: true };
  }
  if (!state.panel.messageId) { state.panel.messageId = message.id; await save(dir, state); }
  if (state.panel.hash !== hash) {
    const edited = await message.edit(payload);
    if (edited?.id !== state.panel.messageId || !isOwnedMessage(edited, botId, [IDS.about])) throw problem('MESSAGE_CONFLICT');
    state.panel.hash = hash;
    await save(dir, state);
    return { updated: true };
  }
  return {};
}
async function renderCase(dir, context, record, log, options) {
  if (record.unavailable) return;
  // Moderation and recovery may have waited on member reads since the original
  // channel check. Never add review metadata to a log that became public.
  log = (await getChannels(context)).log;
  const ids = caseIds(record.nonce);
  let message;
  try {
    message = record.messageId ? await fetchOwnedMessage(log, record.messageId, context.botId, ids)
      : record.messageAttempted ? await findOwnedMessage(log, context.botId, ids) : null;
  } catch (error) {
    if (error.code === 'MESSAGE_UNAVAILABLE' && record.messageId) { record.unavailable = true; await save(dir, context.state); }
    throw error;
  }
  if (message && !record.messageId) { record.messageId = message.id; await save(dir, context.state); }
  const payload = buildGuardCase(record, { emojiIds: options.emojiIds });
  if (!message) {
    if (record.messageAttempted) throw problem('MESSAGE_CREATE_UNCERTAIN');
    record.messageAttempted = true;
    await save(dir, context.state);
    let sendStarted = false;
    try {
      // The durable marker write can outlive the private-channel evidence.
      // Recheck after it, while retaining uncertainty once a POST has begun.
      log = (await getChannels(context)).log;
      sendStarted = true;
      message = await log.send({ ...payload, nonce: record.nonce, enforceNonce: true });
    }
    catch (error) {
      if (!sendStarted || rejected(error)) { record.messageAttempted = false; await save(dir, context.state); }
      throw error;
    }
    if (!isOwnedMessage(message, context.botId, ids)) throw problem('MESSAGE_CONFLICT');
    record.messageId = message.id;
  } else {
    // Both an exact message read and uncertain-send history reconciliation can
    // observe a later permission change. No case metadata may be edited then.
    await getChannels(context);
    if (record.renderedRevision !== record.revision) {
      const updated = await message.edit(payload);
      if (updated?.id !== record.messageId || !isOwnedMessage(updated, context.botId, ids)) throw problem('MESSAGE_CONFLICT');
    }
  }
  if (!record.messageId) record.messageId = message.id;
  record.renderedRevision = record.revision;
  await save(dir, context.state);
}
function admin(member, guild) { return member?.id === guild.ownerId || member?.permissions?.has(P.Administrator) === true; }
async function reviewerFor(context, id) {
  // Interaction permissions describe the original click, not necessarily the
  // member at the time a queued or recovered moderation action is performed.
  // Refresh ownership, roles and this one reviewer; no privileged intent is used.
  try { return await assertCurrentAdministrator(context.guild, id); }
  catch (error) {
    if (error?.code === 'ADMIN_REQUIRED') throw problem('GUARD_ACTION_FORBIDDEN');
    throw problem('GUARD_MEMBER_UNAVAILABLE');
  }
}
async function memberFor(context, id, moderate = false) {
  const me = moderate ? await context.guild.members.fetchMe({ force: true }) : null;
  const member = await context.guild.members.fetch({ user: id, force: true, cache: false });
  if (!member || member.id !== id || member.guild?.id !== context.guild.id || member.user?.bot !== false) throw problem('GUARD_MEMBER_UNAVAILABLE');
  if (moderate) {
    if (admin(member, context.guild) || member.id === context.botId || member.moderatable === false) throw problem('GUARD_ACTION_FORBIDDEN');
    if (!me || me.id !== context.botId || !me.permissions?.has(P.ModerateMembers)) throw problem('MISSING_PERMISSIONS');
    if (typeof me.roles?.highest?.comparePositionTo !== 'function' || !member.roles?.highest || me.roles.highest.comparePositionTo(member.roles.highest) <= 0) throw problem('GUARD_ROLE_HIERARCHY');
  }
  return member;
}
function timeoutOf(member) {
  const value = member.communicationDisabledUntilTimestamp;
  if (value === null || value === undefined) return null;
  if (!timestamp(value)) throw problem('GUARD_MEMBER_UNAVAILABLE');
  return value;
}
function update(record) { record.revision++; }
async function actionSource(dir, context, record) {
  const { log } = await getChannels(context);
  try { await fetchOwnedMessage(log, record.messageId, context.botId, caseIds(record.nonce)); }
  catch (error) {
    if (error?.code === 'MESSAGE_UNAVAILABLE') { record.unavailable = true; await save(dir, context.state); }
    throw error;
  }
  // Current source privacy must survive the final summary read too, before a
  // new decision is accepted or an unattempted moderation intent can proceed.
  await getChannels(context);
}
async function expireAction(dir, context, record, options, knownUnsent = false) {
  const action = record.action;
  if (!action || action.until > now(options)) return false;
  if (action.kind === 'timeout') {
    if (action.attempted && !knownUnsent) {
      // An attempted write is not evidence that Discord applied it. Keep the
      // requested deadline separate from confirmed timeout ownership.
      record.stage = 'unconfirmed'; record.requestUntil = action.until;
      record.notice = 'uncertain_expired';
    } else {
      record.stage = 'review'; record.timeoutAttempted = false;
      record.notice = 'request_expired';
    }
  } else {
    // This case already owns the original timeout. Its fixed window has ended,
    // which says nothing about whether an earlier clear request succeeded.
    record.stage = 'expired';
    record.notice = action.attempted && !knownUnsent ? 'clear_unconfirmed' : 'clear_expired';
  }
  record.action = null; update(record); await save(dir, context.state); return true;
}
async function cancelUnattempted(dir, context, record, notice) {
  if (record.action?.kind === 'timeout') record.timeoutAttempted = false;
  record.action = null; record.notice = notice; update(record); await save(dir, context.state);
}
async function reconcileAction(dir, context, record, member, options) {
  const action = record.action;
  const at = now(options);
  const current = timeoutOf(member);
  if (action.kind === 'timeout' && action.attempted && current === action.until) {
    record.stage = action.until <= at ? 'expired' : 'timed_out';
    record.timeoutUntil = action.until; record.timeoutActorId = action.actorId;
    record.action = null; record.notice = null; update(record); await save(dir, context.state); return true;
  }
  if (await expireAction(dir, context, record, options)) return true;
  if (action.kind === 'clear' && (!current || current <= at)) {
    record.stage = 'cleared'; record.action = null;
    record.notice = action.attempted ? null : 'already_cleared';
    update(record); await save(dir, context.state); return true;
  }
  if ((action.kind === 'timeout' && current && current > at) || (action.kind === 'clear' && current !== record.timeoutUntil)) {
    if (!action.attempted) await cancelUnattempted(dir, context, record, 'existing_timeout');
    else { record.action = null; record.notice = 'existing_timeout'; update(record); await save(dir, context.state); }
    throw problem('GUARD_EXISTING_TIMEOUT');
  }
  return false;
}
async function resumeAction(dir, context, record, options) {
  const at = now(options);
  if (!record.action) {
    if (record.stage === 'timed_out' && record.timeoutUntil <= at) { record.stage = 'expired'; update(record); await save(dir, context.state); }
    return;
  }
  // A fixed absolute deadline never becomes a new ten-minute punishment on retry.
  if (await expireAction(dir, context, record, options)) return;
  const action = record.action;
  let member = await memberFor(context, record.userId, true);
  if (await reconcileAction(dir, context, record, member, options)) return;
  if (!action.attempted) {
    try { await reviewerFor(context, action.actorId); }
    catch (error) {
      if (error?.code === 'GUARD_ACTION_FORBIDDEN') {
        // A definite authorization loss cancels only the not-yet-attempted
        // intent. A later role grant must not silently revive this request.
        await cancelUnattempted(dir, context, record, 'reviewer_changed');
      }
      throw error;
    }
    if (await expireAction(dir, context, record, options)) return;
    await actionSource(dir, context, record);
    if (await expireAction(dir, context, record, options)) return;
    // A bounded second target read protects against another moderator's change
    // during the reviewer/source checks. Discord provides no atomic conditional
    // PATCH across these separate resources; do not loop or promise atomicity.
    member = await memberFor(context, record.userId, true);
    if (await reconcileAction(dir, context, record, member, options)) return;
  }
  if (action.attempted) {
    record.notice = 'uncertain'; update(record); await save(dir, context.state); throw problem('GUARD_TIMEOUT_UNCERTAIN');
  }
  if (await expireAction(dir, context, record, options)) return;
  action.attempted = true;
  await save(dir, context.state);
  // No request has been sent yet in this invocation. If persistence used up the
  // remaining window, safely retire this marker instead of sending a late PATCH.
  if (action.until <= now(options)) { await expireAction(dir, context, record, options, true); return; }
  try { await member.disableCommunicationUntil(action.kind === 'timeout' ? action.until : null, 'Pet Crackers safety review by ' + action.actorId); }
  catch (error) {
    if (rejected(error)) {
      record.action = null; record.notice = 'rejected';
      if (action.kind === 'timeout') record.timeoutAttempted = false;
      update(record); await save(dir, context.state);
    }
    throw error;
  }
  // Confirm using a fresh single-member REST response, never a cached optimistic
  // member object. If this read fails, the persisted intent recovers next poll.
  member = await memberFor(context, record.userId, true);
  const after = timeoutOf(member);
  const checkedAt = now(options);
  if (action.kind === 'timeout' ? after !== action.until : after && after > checkedAt) {
    if (await expireAction(dir, context, record, options)) return;
    record.notice = 'uncertain'; update(record); await save(dir, context.state); throw problem('GUARD_TIMEOUT_UNCERTAIN');
  }
  record.stage = action.until <= checkedAt ? 'expired' : action.kind === 'timeout' ? 'timed_out' : 'cleared';
  if (action.kind === 'timeout') { record.timeoutUntil = action.until; record.timeoutActorId = action.actorId; }
  record.action = null; record.notice = null; update(record); await save(dir, context.state);
}
async function provisionServerGuard(client, options = {}) {
  const dir = dataDirectory(options);
  const result = { status: 'pending', version: VERSION, created: false, updated: false };
  let checkingSetup = false;
  try {
    await lock(queue(dir), async () => {
      const context = await bound(client, dir, true, options);
      options = { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, context.guild) };
      result.guildId = context.guild.id;
      checkingSetup = true;
      await ensureChannels(dir, context);
      const channels = await getChannels(context);
      checkingSetup = false;
      try { result.mentionProtection = await ensureMentionRule(dir, context); }
      catch (error) { result.mentionProtection = 'pending'; result.mentionProtectionCode = safeCode(error, EXTRA_CODES); }
      try { Object.assign(result, await panel(dir, context, channels.trap, options)); }
      catch (error) { result.code = safeCode(error, EXTRA_CODES); }
      const ids = Object.keys(context.state.cases).sort();
      const ordered = [...ids.filter(id => !context.state.scanAfter || id > context.state.scanAfter), ...ids.filter(id => context.state.scanAfter && id <= context.state.scanAfter)];
      let attempts = 0;
      for (const id of ordered.slice(0, 100)) {
        const record = context.state.cases[id];
        context.state.scanAfter = id;
        if (!record.action && record.stage !== 'timed_out' && record.messageId && record.renderedRevision === record.revision) continue;
        attempts++;
        try {
          if (!record.unavailable) {
            if (record.action && record.messageId) await fetchOwnedMessage(channels.log, record.messageId, context.botId, caseIds(id));
            let actionError;
            try { await resumeAction(dir, context, record, options); }
            catch (error) {
              actionError = error;
              const code = safeCode(error, EXTRA_CODES);
              if (!result.code && ['MISSING_PERMISSIONS', 'DISCORD_PERMISSION_DENIED'].includes(code)) {
                result.code = code; result.permissionScope = 'moderation';
              }
            }
            await renderCase(dir, context, record, channels.log, options);
            if (actionError) throw actionError;
          }
        } catch (error) { result.code ||= safeCode(error, EXTRA_CODES); }
        if (attempts >= 5) break;
      }
      await save(dir, context.state);
      if (!result.code) result.status = 'complete';
    });
  } catch (error) {
    result.code ||= safeCode(error, EXTRA_CODES);
    if (checkingSetup && ['MISSING_PERMISSIONS', 'DISCORD_PERMISSION_DENIED'].includes(result.code)) result.permissionScope = 'setup';
  }
  await writeJson(path.join(dir, 'server-guard-status.json'), { ...result, updatedAt: new Date(now(options)).toISOString() }).catch(() => {});
  return result;
}
async function handleGuardMessage(message, options = {}) {
  // New owner policy is enabled by the runtime; preserve legacy review records.
  if (options.autoModeration) return require('./moderation.cjs').handleAutomaticHoneypot(message, options);
  if (!message || !snowflake(message.id) || !snowflake(message.guildId) || !snowflake(message.author?.id) || message.author.bot !== false ||
      message.webhookId || message.system || message.partial || ![MessageType.Default, MessageType.Reply].includes(message.type)) return false;
  const at = now(options);
  if (!timestamp(message.createdTimestamp) || message.createdTimestamp < at - 120_000 || message.createdTimestamp > at + 5000) return false;
  const dir = dataDirectory(options);
  const result = { handled: true, logged: false };
  try {
    // The local check avoids queueing ordinary community traffic behind guard I/O.
    const initial = await bound(message.client, dir);
    if (message.guildId !== initial.guild.id || message.channelId !== initial.state.channels.trap || message.createdTimestamp < initial.state.activatedAt) return false;
    await lock(queue(dir), async () => {
      const context = await bound(message.client, dir);
      options = { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, context.guild) };
      const { state } = context;
      if (message.channelId !== state.channels.trap || message.guildId !== state.guildId) return;
      const previous = state.members[message.author.id];
      if (previous && BigInt(message.id) <= BigInt(previous.lastMessageId)) return;
      const member = await memberFor(context, message.author.id);
      if (admin(member, context.guild)) return;
      const channels = await getChannels(context);
      let record = previous && state.cases[previous.caseId];
      if (!record || record.createdAt + COALESCE_MS <= at || record.stage !== 'review' || record.action || record.unavailable) {
        if (Object.keys(state.cases).length >= MAX_CASES || (!previous && Object.keys(state.members).length >= MAX_CASES)) throw problem('GUARD_CAPACITY');
        const id = randomNonce();
        record = { nonce: id, guildId: state.guildId, trapId: state.channels.trap, userId: message.author.id,
          firstMessageId: message.id, lastMessageId: message.id, createdAt: at, lastAt: at, count: 1, stage: 'review',
          messageId: null, messageAttempted: false, unavailable: false, timeoutAttempted: false, timeoutUntil: null,
          timeoutActorId: null, lastActorId: null, lastInteractionId: null, action: null, notice: null, revision: 0, renderedRevision: null };
        state.cases[id] = record;
      } else {
        record.lastMessageId = message.id; record.lastAt = at; record.count = Math.min(1_000_000, record.count + 1); update(record);
      }
      state.members[message.author.id] = { lastMessageId: message.id, caseId: record.nonce };
      await save(dir, state);
      await renderCase(dir, context, record, channels.log, options);
      result.logged = true;
      result.caseId = record.nonce;
    });
  } catch (error) { result.code = safeCode(error, EXTRA_CODES); }
  return result;
}
async function answer(interaction, value) {
  const payload = typeof value === 'string' ? buildGuardStatus(value) : value;
  if (interaction.deferred) { payload.flags = MessageFlags.IsComponentsV2; await interaction.editReply(payload); }
  else await interaction.reply(payload);
}
function actionResult(name, record) {
  if (name === 'dismiss') return 'Case dismissed. No moderation action was applied.';
  if (record.notice === 'request_expired') return 'The timeout request expired before it could start. No timeout was sent. An administrator can review the case again.';
  if (record.stage === 'unconfirmed') return 'The timeout request’s time window has ended. Its result could not be confirmed, and it will not be sent again.';
  if (record.notice === 'clear_expired') return 'The original timeout window ended before the clear request could start. No clear request was sent.';
  if (record.notice === 'clear_unconfirmed') return 'The original timeout window has ended. The earlier clear request’s result was not confirmed, and it will not be sent again.';
  if (record.stage === 'expired') return 'This case’s original timeout window has ended.';
  if (record.notice === 'already_cleared') return 'This case’s timeout is already inactive. No clear request was needed or sent.';
  return name === 'timeout' ? 'This case’s timeout has been confirmed. Its original expiry has not changed.' : 'This case’s timeout has been cleared.';
}
async function handleGuardInteraction(interaction, options = {}) {
  const id = interaction?.customId;
  if (!interaction?.isButton?.() || typeof id !== 'string' || !id.startsWith('pc:guard:') ||
      ![interaction.id, interaction.guildId, interaction.channelId, interaction.user?.id].every(snowflake) ||
      interaction.user.bot || interaction.deferred || interaction.replied) return false;
  const dir = dataDirectory(options);
  let acknowledgementConfirmed = false;
  const acknowledgement = interaction.deferReply({ flags: MessageFlags.Ephemeral })
    .then(() => { acknowledgementConfirmed = true; return null; }, error => error);
  try {
    await lock(queue(dir), async () => {
      const ackError = await acknowledgement;
      if (ackError) throw ackError;
      const context = await bound(interaction.client, dir);
      options = { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, context.guild) };
      const { state, guild, botId } = context;
      if (interaction.guildId !== guild.id) throw problem('GUARD_SOURCE_INVALID');
      if (id === IDS.about) {
        if (interaction.channelId !== state.channels.trap || interaction.message?.id !== state.panel.messageId || !isOwnedMessage(interaction.message, botId, [IDS.about])) throw problem('GUARD_SOURCE_INVALID');
        await answer(interaction, buildGuardHelp(options)); return;
      }
      if (interaction.user.id !== guild.ownerId && interaction.memberPermissions?.has(P.Administrator) !== true) throw problem('GUARD_ACTION_FORBIDDEN');
      let action;
      for (const [name, prefix] of [['dismiss', IDS.dismiss], ['timeout', IDS.timeout], ['clear', IDS.clear]]) if (id.startsWith(prefix) && nonce(id.slice(prefix.length))) action = { name, caseId: id.slice(prefix.length) };
      const record = action && state.cases[action.caseId];
      if (!record || record.unavailable || interaction.channelId !== state.channels.log || interaction.message?.id !== record.messageId ||
          !isOwnedMessage(interaction.message, botId, caseIds(record.nonce))) throw problem('GUARD_SOURCE_INVALID');
      const channels = await getChannels(context);
      await fetchOwnedMessage(channels.log, record.messageId, botId, caseIds(record.nonce));
      if (record.lastInteractionId && BigInt(interaction.id) <= BigInt(record.lastInteractionId)) { await answer(interaction, 'This review action was already handled.'); return; }
      if (record.action) throw problem('GUARD_ACTION_PENDING');
      await reviewerFor(context, interaction.user.id);
      await actionSource(dir, context, record);
      const at = now(options);
      if (action.name === 'dismiss') {
        if (record.stage !== 'review') throw problem('GUARD_ACTION_ALREADY_USED');
        record.stage = 'dismissed'; record.notice = null;
      } else if (action.name === 'timeout') {
        if (record.stage !== 'review' || record.timeoutAttempted) throw problem('GUARD_ACTION_ALREADY_USED');
        // Verify that this would not replace another moderator's active timeout.
        const member = await memberFor(context, record.userId, true);
        if ((timeoutOf(member) || 0) > at) throw problem('GUARD_EXISTING_TIMEOUT');
        record.timeoutAttempted = true;
        // Whole-second precision keeps the ownership comparison stable across
        // Discord's timestamp serialization, without extending the duration.
        record.action = { kind: 'timeout', actorId: interaction.user.id, interactionId: interaction.id, at,
          until: Math.floor((at + TIMEOUT_MS) / 1000) * 1000, attempted: false };
        record.notice = null;
      } else {
        if (record.stage !== 'timed_out' || !record.timeoutUntil || record.timeoutUntil <= at) throw problem('GUARD_ACTION_ALREADY_USED');
        const member = await memberFor(context, record.userId, true);
        if (timeoutOf(member) !== record.timeoutUntil) throw problem('GUARD_EXISTING_TIMEOUT');
        record.action = { kind: 'clear', actorId: interaction.user.id, interactionId: interaction.id, at, until: record.timeoutUntil, attempted: false };
        record.notice = null;
      }
      record.lastActorId = interaction.user.id; record.lastInteractionId = interaction.id; update(record);
      await save(dir, state);
      let actionError;
      try { await resumeAction(dir, context, record, options); }
      catch (error) { actionError = error; }
      await renderCase(dir, context, record, channels.log, options);
      if (actionError) throw actionError;
      await answer(interaction, actionResult(action.name, record));
    });
  } catch (error) {
    if (!acknowledgementConfirmed) return true;
    const code = safeCode(error, EXTRA_CODES);
    const wording = code === 'GUARD_ACTION_FORBIDDEN' ? 'Only server administrators can review safety cases. Owners and administrators cannot be timed out.'
      : code === 'GUARD_EXISTING_TIMEOUT' ? 'A different timeout is active or this case’s timeout has changed. It has not been overwritten or cleared.'
      : code === 'GUARD_ACTION_ALREADY_USED' ? 'This action is no longer available for this case.'
      : ['GUARD_ACTION_PENDING', 'GUARD_TIMEOUT_UNCERTAIN'].includes(code) ? 'The saved action is being checked. Its expiry will not be extended and the timeout will not be sent again.'
      : 'This action could not finish. The saved case is preserved for review. (' + code + ')';
    await answer(interaction, wording).catch(() => {});
  }
  return true;
}

async function getGuardModerationContext(client, options = {}) {
  const context = await bound(client, dataDirectory(options));
  const channels = await getChannels(context);
  return { ...context, ...channels };
}

module.exports = { provisionServerGuard, handleGuardMessage, handleGuardInteraction, getGuardModerationContext };

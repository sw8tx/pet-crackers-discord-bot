'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { PermissionFlagsBits: P, MessageFlags, ChannelType } = require('discord.js');
const { dataDirectory, readJson, writeJson, lock, problem, safeCode, snowflake, nonce, object, now,
  loadLayout, isOwnedMessage, isOwnedInteractionReply, fetchOwnedMessage, ensurePublicPanel } = require('./community-core.cjs');
const { readEmojiIds } = require('./community-theme.cjs');
const { assertRoleMutationSafety } = require('./role-safety.cjs');
const { readMemberProgress } = require('./leveling.cjs');
const { getUserLocale } = require('./languages.cjs');
const { HUB_VERSION, HUB_IDS: IDS, ROLE_SPECS, SELECTABLE, buildMemberHub, buildRolePicker,
  buildMemberStatus, buildMemberProfile, buildServerGuide, buildIconGuide } = require('./member-hub-content.cjs');

const PANEL_IDS = [IDS.roles, IDS.profile, IDS.guide, IDS.rules, IDS.icons];
const KEYS = new Set(ROLE_SPECS.map(role => role.key));
const CHOICE_KEYS = new Set(SELECTABLE.map(role => role.key));
const MAX_MEMBERS = 10000;
const EXTRA_CODES = ['MEMBER_HUB_PENDING', 'ROLE_NAME_CONFLICT', 'SAVED_ROLE_UNAVAILABLE', 'ROLE_STATE_UNCERTAIN',
  'ROLE_CREATE_UNCERTAIN', 'ROLE_HIERARCHY', 'ROLE_ACCESS_CONFLICT', 'MEMBER_UNAVAILABLE', 'PREFERENCES_LIMIT',
  'FORM_INVALID', 'FORM_EXPIRED', 'ROLE_CHANGE_PENDING'];
const statePath = dir => path.join(dir, 'member-hub.json');
const stamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
const rejected = error => [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(error?.status);
function validSelection(values) {
  return Array.isArray(values) && values.length <= SELECTABLE.length && new Set(values).size === values.length &&
    values.every(key => CHOICE_KEYS.has(key));
}
function validate(state) {
  if (!object(state) || state.schema !== 1 || state.version !== HUB_VERSION || !snowflake(state.guildId) ||
      !snowflake(state.botId) || !snowflake(state.channelId) || !object(state.roleIds) || !object(state.attempted) ||
      !object(state.members) || Object.keys(state.members).length > MAX_MEMBERS) throw problem('STATE_INVALID');
  const ids = Object.values(state.roleIds);
  if (new Set(ids).size !== ids.length || ids.some(id => !snowflake(id) || id === state.guildId) ||
      Object.keys(state.roleIds).some(key => !KEYS.has(key)) ||
      Object.entries(state.attempted).some(([key, value]) => !KEYS.has(key) || typeof value !== 'boolean')) throw problem('STATE_INVALID');
  for (const [userId, member] of Object.entries(state.members)) {
    if (!snowflake(userId) || userId === state.botId || !object(member) || !validSelection(member.selection) ||
        (member.rulesReadAt !== null && !stamp(member.rulesReadAt)) ||
        (member.lastInteractionId !== null && !snowflake(member.lastInteractionId)) ||
        (member.consumedFormNonce !== undefined && !nonce(member.consumedFormNonce)) ||
        !stamp(member.retryAt) || !Number.isSafeInteger(member.failures) || member.failures < 0 || member.failures > 8) throw problem('STATE_INVALID');
    const pending = member.pending;
    if (pending !== null && (!object(pending) || !snowflake(pending.interactionId) || !stamp(pending.requestedAt) ||
        !['preferences', 'rules'].includes(pending.kind) || !validSelection(pending.selection) ||
        pending.interactionId !== member.lastInteractionId)) throw problem('STATE_INVALID');
  }
  return state;
}
async function bound(client, dir, allowMissing = false) {
  const context = await loadLayout(client, dir);
  if (!snowflake(context.layout.channelIds.welcome)) throw problem('LAYOUT_PENDING');
  const raw = await readJson(statePath(dir), 8 * 1024 * 1024);
  const state = raw === null ? null : validate(raw);
  if (!state && !allowMissing) throw problem('MEMBER_HUB_PENDING');
  if (state && (state.guildId !== context.guild.id || state.botId !== context.botId || state.channelId !== context.layout.channelIds.welcome)) {
    throw problem('GUILD_BINDING_CONFLICT');
  }
  return { ...context, state };
}
async function updateState(client, dir, action) {
  return lock(dir + ':member-hub-state', async () => {
    const context = await bound(client, dir);
    const result = await action(context.state, context);
    validate(context.state);
    await writeJson(statePath(dir), context.state);
    return result;
  });
}
async function initialize(client, dir) {
  return lock(dir + ':member-hub-state', async () => {
    const context = await bound(client, dir, true);
    if (context.state) return context;
    // A surviving panel proves that this is not a first install. Do not lose
    // role ownership/bindings just because the feature index was removed.
    if (await readJson(path.join(dir, 'member-hub-panel.json'), 32768)) throw problem('STATE_INVALID');
    context.state = { schema: 1, version: HUB_VERSION, guildId: context.guild.id, botId: context.botId,
      channelId: context.layout.channelIds.welcome, roleIds: {}, attempted: {}, members: {} };
    await writeJson(statePath(dir), context.state);
    return context;
  });
}
async function authoritativeRoles(context) {
  const { guild, botId } = context;
  const roles = await guild.roles.fetch();
  if (!roles || typeof roles.values !== 'function' || !roles.has(guild.id)) throw problem('ROLE_STATE_UNCERTAIN');
  for (const role of roles.values()) {
    if (!snowflake(role?.id) || typeof role.name !== 'string' || (role.guild?.id && role.guild.id !== guild.id)) throw problem('ROLE_STATE_UNCERTAIN');
  }
  const me = await guild.members.fetchMe({ force: true });
  if (me?.id !== botId || !me.permissions?.has(P.ManageRoles)) throw problem('MISSING_PERMISSIONS');
  const channels = await guild.channels.fetch();
  if (!channels || typeof channels.values !== 'function' || !channels.has(context.state.channelId)) throw problem('ROLE_STATE_UNCERTAIN');
  for (const channel of channels.values()) {
    if (!snowflake(channel?.id) || channel.guildId !== guild.id || !channel.permissionOverwrites?.cache) throw problem('ROLE_STATE_UNCERTAIN');
  }
  return { roles, me, channels };
}
function validateRole(role, spec, context, remote) {
  if (!role || role.id === context.guild.id || role.name !== spec.name || role.managed !== false ||
      role.permissions?.bitfield !== 0n || (role.tags && Object.keys(role.tags).length)) throw problem('ROLE_NAME_CONFLICT');
  // A zero-permission role can still unlock (or restrict) a channel through an
  // overwrite. Such a role must never become freely self-assignable/removable.
  for (const channel of remote.channels.values()) {
    const overwrite = channel.permissionOverwrites.cache.get(role.id);
    if (overwrite && (overwrite.allow?.bitfield !== 0n || overwrite.deny?.bitfield !== 0n)) throw problem('ROLE_ACCESS_CONFLICT');
  }
  if (typeof remote.me.roles?.highest?.comparePositionTo !== 'function' || remote.me.roles.highest.comparePositionTo(role) <= 0) {
    throw problem('ROLE_HIERARCHY');
  }
  return role;
}
async function ensureRoles(client, dir) {
  return lock(dir + ':member-hub-roles', async () => {
    const context = await bound(client, dir);
    let remote = await authoritativeRoles(context);
    // Preflight every name before creating the first role.
    for (const spec of ROLE_SPECS) {
      const matches = [...remote.roles.values()].filter(role => role.name === spec.name);
      if (matches.length > 1) throw problem('ROLE_NAME_CONFLICT');
      const saved = context.state.roleIds[spec.key];
      if (saved && !remote.roles.has(saved)) throw problem('SAVED_ROLE_UNAVAILABLE');
      if (saved && matches[0]?.id !== saved) throw problem('ROLE_NAME_CONFLICT');
      if (matches[0]) validateRole(matches[0], spec, context, remote);
      if (!matches.length && context.state.attempted[spec.key]) throw problem('ROLE_CREATE_UNCERTAIN');
    }
    for (const spec of [...ROLE_SPECS].reverse()) {
      const latest = await bound(client, dir);
      if (latest.state.roleIds[spec.key]) continue;
      // Refresh between creations so a new conflict cannot be hidden by cache.
      remote = await authoritativeRoles(latest);
      const matches = [...remote.roles.values()].filter(role => role.name === spec.name);
      if (matches.length > 1) throw problem('ROLE_NAME_CONFLICT');
      let role = matches[0];
      if (role) validateRole(role, spec, latest, remote);
      else {
        if (latest.state.attempted[spec.key]) throw problem('ROLE_CREATE_UNCERTAIN');
        await updateState(client, dir, state => { state.attempted[spec.key] = true; });
        try {
          role = await latest.guild.roles.create({ name: spec.name, permissions: 0n, mentionable: false, hoist: false,
            colors: { primaryColor: spec.color }, reason: 'Requested Pet Crackers community preferences' });
        } catch (error) {
          if (rejected(error)) await updateState(client, dir, state => { state.attempted[spec.key] = false; });
          throw error;
        }
        if (!snowflake(role?.id) || remote.roles.has(role.id)) throw problem('ROLE_STATE_UNCERTAIN');
        validateRole(role, spec, latest, remote);
      }
      await updateState(client, dir, state => { state.roleIds[spec.key] = role.id; });
    }
    return bound(client, dir);
  });
}
async function checkedRoleContext(client, dir) {
  const context = await bound(client, dir);
  const remote = await authoritativeRoles(context);
  for (const spec of ROLE_SPECS) {
    const id = context.state.roleIds[spec.key];
    if (!id || !remote.roles.has(id)) throw problem('SAVED_ROLE_UNAVAILABLE');
    const matches = [...remote.roles.values()].filter(role => role.name === spec.name);
    if (matches.length !== 1 || matches[0].id !== id) throw problem('ROLE_NAME_CONFLICT');
    validateRole(remote.roles.get(id), spec, context, remote);
  }
  return { ...context, ...remote };
}
async function memberFor(guild, id) {
  const member = await guild.members.fetch({ user: id, force: true, cache: false });
  if (member?.id !== id || member.user?.bot || member.guild?.id !== guild.id || !member.roles?.cache) throw problem('MEMBER_UNAVAILABLE');
  return member;
}
async function applyPending(client, dir, userId, options) {
  const context = await checkedRoleContext(client, dir);
  const pending = context.state.members[userId]?.pending;
  if (!pending) return;
  let member = await memberFor(context.guild, userId);
  const choices = pending.kind === 'rules' ? [ROLE_SPECS[0]] : SELECTABLE;
  for (const spec of choices) {
    const wanted = pending.kind === 'rules' || pending.selection.includes(spec.key);
    const id = context.state.roleIds[spec.key];
    if (member.roles.cache.has(id) === wanted) continue;
    // A member lookup or an earlier PUT/DELETE can outlive the original
    // channel snapshot. Recheck before each mutation so adding a private
    // access role or removing a restrictive role cannot slip through.
    await assertRoleMutationSafety(context.guild, { botId: context.botId,
      roles: ROLE_SPECS.map(role => ({ id: context.state.roleIds[role.key], name: role.name })), sourceIds: [context.state.channelId] });
    // Declarative intent is already durable. Single-role PUT/DELETE operations
    // are idempotent and preserve every role outside this explicit allowlist.
    await member.roles[wanted ? 'add' : 'remove'](id, 'Member-selected Pet Crackers community preference');
  }
  member = await memberFor(context.guild, userId);
  if (choices.some(spec => member.roles.cache.has(context.state.roleIds[spec.key]) !==
    (pending.kind === 'rules' || pending.selection.includes(spec.key)))) throw problem('ROLE_CHANGE_PENDING');
  await updateState(client, dir, state => {
    const record = state.members[userId];
    if (record.pending?.interactionId !== pending.interactionId) throw problem('STATE_INVALID');
    if (pending.kind === 'rules') record.rulesReadAt ||= pending.requestedAt;
    else record.selection = pending.selection;
    record.pending = null;
    record.retryAt = 0;
    record.failures = 0;
  });
}
async function retryPending(client, dir, userId, options) {
  try { await applyPending(client, dir, userId, options); return null; }
  catch (error) {
    await updateState(client, dir, state => {
      const member = state.members[userId];
      if (!member?.pending) return;
      member.failures = Math.min(8, member.failures + 1);
      member.retryAt = now(options) + Math.min(15 * 60_000, 30_000 * 2 ** (member.failures - 1));
    });
    return safeCode(error, EXTRA_CODES);
  }
}
async function provisionMemberHub(client, options = {}) {
  const dir = dataDirectory(options);
  const result = { status: 'pending', version: HUB_VERSION, created: false, updated: false };
  return lock(dir + ':member-hub-provision', async () => {
    try {
      let context = await initialize(client, dir);
      const emojiIds = await readEmojiIds(dir, context.guild);
      try { context = await ensureRoles(client, dir); }
      catch (error) { result.code = safeCode(error, EXTRA_CODES); }
      try {
        Object.assign(result, await ensurePublicPanel(client, { ...options, dataDir: dir, feature: 'member-hub-panel',
          channelKey: 'welcome', version: HUB_VERSION, payload: buildMemberHub({ channels: context.layout.channelIds, emojiIds }), expectedIds: PANEL_IDS }));
      } catch (error) { result.code ||= safeCode(error, EXTRA_CODES); }
      // Respect deletion of the public hub while still finishing role changes
      // which members already requested and which are durably queued.
      const { state } = await bound(client, dir);
      const due = Object.entries(state.members).filter(([, member]) => member.pending && member.retryAt <= now(options))
        .sort((a, b) => a[1].retryAt - b[1].retryAt).slice(0, 5);
      for (const [userId] of due) {
        const code = await lock(dir + ':member-hub-user:' + userId, () => retryPending(client, dir, userId, options));
        result.code ||= code;
      }
      // A quiet retry pass is not proof that every saved choice has finished:
      // later deadlines and the bounded five-member batch may leave work queued.
      const current = await bound(client, dir);
      result.pendingRoles = Object.values(current.state.members).filter(member => member.pending).length;
      if (result.pendingRoles) result.code ||= 'ROLE_CHANGE_PENDING';
      result.status = result.code ? 'pending' : 'complete';
    } catch (error) { result.status = 'pending'; result.code = safeCode(error, EXTRA_CODES); }
    await writeJson(path.join(dir, 'member-hub-status.json'), { ...result, updatedAt: new Date(now(options)).toISOString() }).catch(() => {});
    return result;
  });
}
async function publicSource(interaction, dir) {
  const context = await bound(interaction.client, dir);
  const panel = await readJson(path.join(dir, 'member-hub-panel.json'), 32768);
  if (!panel || panel.guildId !== context.guild.id || panel.channelId !== context.state.channelId ||
      interaction.guildId !== panel.guildId || interaction.channelId !== panel.channelId ||
      interaction.message?.id !== panel.messageId || !isOwnedMessage(interaction.message, context.botId, PANEL_IDS)) throw problem('FORM_INVALID');
  return context;
}
function consentBinding(context, panel, interaction, sourceMessageId) {
  if (!panel || panel.schema !== 1 || panel.guildId !== context.guild.id || panel.channelId !== context.state.channelId ||
      !snowflake(sourceMessageId) || panel.messageId !== sourceMessageId ||
      interaction.guildId !== panel.guildId || interaction.channelId !== panel.channelId) throw problem('FORM_INVALID');
}
async function freshConsentSource(interaction, dir, sourceMessageId) {
  const context = await bound(interaction.client, dir);
  consentBinding(context, await readJson(path.join(dir, 'member-hub-panel.json'), 32768), interaction, sourceMessageId);
  const { guild, botId } = context;
  // Reading the source needs current role definitions and bot membership, not
  // Manage Roles. A valid choice may still wait safely for assignment rights.
  const roles = await guild.roles.fetch();
  if (!roles || typeof roles.entries !== 'function' || !roles.has(guild.id)) throw problem('ROLE_STATE_UNCERTAIN');
  for (const [id, role] of roles) {
    if (!snowflake(id) || role?.id !== id || role.guild?.id !== guild.id ||
        typeof role.permissions?.bitfield !== 'bigint') throw problem('ROLE_STATE_UNCERTAIN');
  }
  const me = await guild.members.fetchMe({ force: true });
  if (me?.id !== botId || (me.guild?.id !== undefined && me.guild.id !== guild.id)) throw problem('MISSING_PERMISSIONS');
  const checkChannel = channel => {
    if (!channel || channel.id !== context.state.channelId || channel.guildId !== guild.id) throw problem('SAVED_CHANNEL_UNAVAILABLE');
    if (![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) throw problem('CHANNEL_TYPE_CONFLICT');
    if (channel.viewable === false || (BigInt(channel.flags?.bitfield || 0) & (1n << 17n)) ||
        !channel.permissionsFor(guild.roles.everyone)?.has(P.ViewChannel)) throw problem('PRIVATE_CHANNEL_CONFLICT');
    const permissions = channel.permissionsFor(me);
    if (![P.ViewChannel, P.ReadMessageHistory].every(bit => permissions?.has(bit))) throw problem('MISSING_PERMISSIONS');
  };
  const fetchChannel = async () => {
    let channel;
    try { channel = await guild.channels.fetch(context.state.channelId, { force: true }); }
    catch (error) { throw Number(error?.code) === 10003 ? problem('SAVED_CHANNEL_UNAVAILABLE') : error; }
    checkChannel(channel);
    return channel;
  };
  const first = await fetchChannel();
  const message = await fetchOwnedMessage(first, sourceMessageId, botId, PANEL_IDS);
  // A deleted/changed welcome panel cannot authorize fresh consent. Recheck
  // visibility after the exact message read before accepting a new request.
  const channel = await fetchChannel();
  return {
    assertCurrent(current, panel) {
      if (current.guild.id !== guild.id || current.botId !== botId || current.state.channelId !== context.state.channelId) {
        throw problem('GUILD_BINDING_CONFLICT');
      }
      consentBinding(current, panel, interaction, sourceMessageId);
      if (guild.channels.cache?.get(channel.id) !== channel) throw problem('SAVED_CHANNEL_UNAVAILABLE');
      checkChannel(channel);
      if (!isOwnedMessage(message, botId, PANEL_IDS)) throw problem('MESSAGE_CONFLICT');
    },
  };
}
function validateRoleForm(form, context, panel, interaction, id, options) {
  const flags = Number(interaction.message?.flags?.bitfield ?? interaction.message?.flags ?? 0);
  if (!form || form.schema !== 2 || form.nonce !== id || form.userId !== interaction.user.id ||
      form.guildId !== interaction.guildId || form.guildId !== context.guild.id || form.channelId !== interaction.channelId ||
      form.channelId !== context.state.channelId || form.sourceMessageId !== panel?.messageId ||
      !stamp(form.expiresAt) || form.usedAt !== null || !(flags & MessageFlags.Ephemeral) ||
      !isOwnedInteractionReply(interaction.message, context.botId, [IDS.select + id]) || !validSelection(interaction.values)) throw problem('FORM_INVALID');
  if (form.expiresAt <= now(options)) throw problem('FORM_EXPIRED');
  return form;
}
function formPath(dir, userId) {
  if (!snowflake(userId)) throw problem('STATE_INVALID');
  return path.join(dir, 'member-hub', 'forms', userId + '.json');
}
async function answer(interaction, payload) {
  const response = { ...payload, flags: MessageFlags.IsComponentsV2 };
  await interaction.editReply(response);
}
async function chooseRoles(interaction, dir, options) {
  const context = await publicSource(interaction, dir);
  const checked = await checkedRoleContext(interaction.client, dir);
  const member = await memberFor(checked.guild, interaction.user.id);
  const emojiIds = await readEmojiIds(dir, context.guild);
  const source = await freshConsentSource(interaction, dir, interaction.message.id);
  const current = await bound(interaction.client, dir);
  source.assertCurrent(current, await readJson(path.join(dir, 'member-hub-panel.json'), 32768));
  // Old picker forms did not bind consumption to their accepted role intent.
  // Require a fresh v2 picker after update; old pending intents still recover.
  const form = { schema: 2, nonce: crypto.randomBytes(12).toString('hex'), userId: interaction.user.id,
    guildId: context.guild.id, channelId: context.state.channelId, sourceMessageId: interaction.message.id,
    expiresAt: now(options) + 15 * 60_000, usedAt: null };
  await writeJson(formPath(dir, interaction.user.id), form);
  await answer(interaction, buildRolePicker({ nonce: form.nonce,
    selected: SELECTABLE.filter(spec => member.roles.cache.has(checked.state.roleIds[spec.key])).map(spec => spec.key), emojiIds,
    locale: options.locale || 'en' }));
}
async function saveRequest(interaction, dir, kind, selected, options, formNonce, readConsent) {
  if (kind === 'preferences' && !nonce(formNonce)) throw problem('FORM_INVALID');
  if (typeof readConsent !== 'function') throw problem('STATE_INVALID');
  let accepted = false;
  await updateState(interaction.client, dir, async (state, context) => {
    const prior = state.members[interaction.user.id];
    // The accepted nonce lives in the same atomic record as the desired set.
    // A failed form-consumption write, role response or restart cannot revive it,
    // even when Discord delivers a later interaction with different choices.
    if (kind === 'preferences' && prior?.consumedFormNonce === formNonce) return;
    if (prior?.lastInteractionId && BigInt(interaction.id) <= BigInt(prior.lastInteractionId)) return;
    if (!prior && Object.keys(state.members).length >= MAX_MEMBERS) throw problem('PREFERENCES_LIMIT');
    // Finish an older consented request before accepting a new one. Users can
    // retry after a transient Discord failure; no previous intent is lost.
    if (prior?.pending) throw problem('ROLE_CHANGE_PENDING');
    // Re-read local bindings/forms after remote source checks, under the short
    // state queue. No Discord request is held inside this consent commit.
    const assertConsent = await readConsent(context);
    assertConsent();
    const record = prior || { selection: [], rulesReadAt: null, lastInteractionId: null, pending: null, retryAt: 0, failures: 0 };
    record.lastInteractionId = interaction.id;
    if (kind === 'preferences') record.consumedFormNonce = formNonce;
    record.pending = { kind, selection: selected, interactionId: interaction.id, requestedAt: now(options) };
    record.retryAt = 0;
    state.members[interaction.user.id] = record;
    accepted = true;
  });
  if (!accepted) return false;
  const code = await retryPending(interaction.client, dir, interaction.user.id, options);
  if (code) throw problem(code);
  return true;
}
async function acceptRules(interaction, dir, options) {
  const context = await publicSource(interaction, dir);
  const source = await freshConsentSource(interaction, dir, interaction.message.id);
  if (!await saveRequest(interaction, dir, 'rules', [], options, null, async current => {
    const panel = await readJson(path.join(dir, 'member-hub-panel.json'), 32768);
    return () => source.assertCurrent(current, panel);
  })) {
    return answer(interaction, buildMemberStatus('This action was already handled. Your current profile has been preserved.'));
  }
  await answer(interaction, buildMemberStatus('✅ The server rules are marked as read and your **Community Member** badge is ready.\n\nYou can now choose your notification and platform roles from **Choose Roles**.', await readEmojiIds(dir, context.guild)));
}
async function selectRoles(interaction, dir, id, options) {
  const context = await bound(interaction.client, dir);
  const panel = await readJson(path.join(dir, 'member-hub-panel.json'), 32768);
  let form = validateRoleForm(await readJson(formPath(dir, interaction.user.id), 4096), context, panel, interaction, id, options);
  const source = await freshConsentSource(interaction, dir, form.sourceMessageId);
  // Persist nonce consumption together with the desired set, before role I/O.
  // usedAt is a secondary form marker, not the evidence of accepted consent.
  const accepted = await saveRequest(interaction, dir, 'preferences', [...interaction.values].sort(), options, id, async current => {
    const currentPanel = await readJson(path.join(dir, 'member-hub-panel.json'), 32768);
    const currentForm = await readJson(formPath(dir, interaction.user.id), 4096);
    return () => {
      form = validateRoleForm(currentForm, current, currentPanel, interaction, id, options);
      source.assertCurrent(current, currentPanel);
    };
  });
  form.usedAt = now(options);
  await writeJson(formPath(dir, interaction.user.id), form);
  if (!accepted) return answer(interaction, buildMemberStatus('This action was already handled. Your current role preferences have been preserved.'));
  const names = SELECTABLE.filter(spec => interaction.values.includes(spec.key)).map(spec => '**' + spec.name + '**');
  await answer(interaction, buildMemberStatus('✅ Your preferences are saved.\n\n' + (names.length ? names.join(' · ') : 'You have opted out of notification and platform roles.')
    + '\n\nUse **Choose Roles** whenever you want to update them.', await readEmojiIds(dir, context.guild)));
}
async function showProfile(interaction, dir, options = {}) {
  const context = await publicSource(interaction, dir);
  const results = await Promise.allSettled([
    readMemberProgress(interaction.client, { dataDir: dir, userId: interaction.user.id }),
    currentProfileRoles(context, interaction.user.id),
    readEmojiIds(dir, context.guild),
  ]);
  const savedProgress = results[0].status === 'fulfilled' ? results[0].value : null;
  const progress = savedProgress?.guildId === context.guild.id && savedProgress.userId === interaction.user.id ? savedProgress : null;
  const record = context.state.members[interaction.user.id];
  await answer(interaction, buildMemberProfile({ userId: interaction.user.id, progress,
    roles: results[1].status === 'fulfilled' ? results[1].value : null,
    rulesReadAt: record?.rulesReadAt ?? null, pending: record?.pending ?? null,
    channels: context.layout.channelIds, emojiIds: results[2].status === 'fulfilled' ? results[2].value : {},
    locale: options.locale || 'en' }));
}
async function currentProfileRoles(context, userId) {
  const fetched = await context.guild.roles.fetch();
  if (!fetched || typeof fetched.values !== 'function') throw problem('ROLE_STATE_UNCERTAIN');
  const roles = new Map();
  for (const role of fetched.values()) {
    if (!snowflake(role?.id) || role.guild?.id !== context.guild.id || roles.has(role.id) ||
        typeof role.name !== 'string' || role.name.length < 1 || role.name.length > 100) throw problem('ROLE_STATE_UNCERTAIN');
    roles.set(role.id, role);
  }
  if (!roles.has(context.guild.id)) throw problem('ROLE_STATE_UNCERTAIN');
  const member = await memberFor(context.guild, userId);
  if (member.user?.id !== userId || member.user.bot !== false || typeof member.roles.cache.has !== 'function') throw problem('MEMBER_UNAVAILABLE');
  // Resolve only the saved IDs. A role with the old name is not a replacement,
  // and a profile read must never repair manually changed membership or roles.
  return ROLE_SPECS.map(spec => {
    const id = context.state.roleIds[spec.key];
    if (!id) return { key: spec.key, state: 'not-configured', name: spec.name, changed: false };
    const role = roles.get(id);
    if (!role) return { key: spec.key, state: 'missing', name: spec.name, changed: false };
    if (typeof role.managed !== 'boolean' || typeof role.permissions?.bitfield !== 'bigint') throw problem('ROLE_STATE_UNCERTAIN');
    const changed = role.name !== spec.name || role.managed || role.permissions.bitfield !== 0n ||
      Boolean(role.tags && Object.keys(role.tags).length) || [...roles.values()].filter(item => item.name === spec.name).length !== 1;
    return { key: spec.key, state: member.roles.cache.has(id) ? 'held' : 'not-held', name: role.name, changed };
  });
}
function interactionFailure(id, code) {
  const invalidSource = ['FORM_INVALID', 'FORM_EXPIRED'].includes(code);
  const unavailableSource = ['MESSAGE_UNAVAILABLE', 'MESSAGE_CONFLICT', 'SAVED_CHANNEL_UNAVAILABLE',
    'CHANNEL_TYPE_CONFLICT', 'PRIVATE_CHANNEL_CONFLICT'].includes(code);
  const readOnly = {
    [IDS.profile]: ['Community Profile', 'My Profile', 'Your community profile'],
    [IDS.guide]: ['Server Guide', 'Server Guide', 'The Server Guide'],
    [IDS.icons]: ['Icon Pack', 'Icon Pack', 'The Icon Pack'],
  }[id];
  if (readOnly) {
    const [title, label, subject] = readOnly;
    return { title, text: invalidSource ? `Open ${label} from the current welcome panel.`
      : `${subject} could not be loaded right now. Please try again shortly.` };
  }
  if (code === 'ROLE_CHANGE_PENDING') return { title: 'Saved Change Pending',
    text: 'Your previous role change is still being completed. Check **My Profile** shortly before submitting another change.' };
  if (unavailableSource) return { title: id === IDS.rules ? 'Rules Acknowledgement' : 'Choose Roles',
    text: 'The welcome panel is unavailable or has changed. Ask the team to check it, then use the current welcome panel again.' };
  if (id === IDS.rules) return { title: 'Rules Acknowledgement', text: invalidSource
    ? "Read **Server Rules** in the rules channel, then use **I've Read the Rules** on the current welcome panel."
    : 'Your rules acknowledgement could not finish. Check **My Profile** for any saved change waiting to retry. The team can check the bot’s role permissions.' };
  if (invalidSource) return { title: 'Choose Roles',
    text: 'This menu is expired or no longer matches your profile. Open **Choose Roles** again in welcome.' };
  if (id === IDS.roles) return { title: 'Choose Roles',
    text: 'The role picker could not be opened right now. Your current roles were not changed. The team can check the bot’s role permissions.' };
  return { title: 'Choose Roles',
    text: 'Your role choice could not finish. Check **My Profile** for any saved change waiting to retry. The team can check the bot’s role permissions.' };
}
async function handleMemberHubInteraction(interaction, options = {}) {
  const id = interaction?.customId;
  const isPublic = interaction.isButton?.() && PANEL_IDS.includes(id);
  const selected = interaction.isStringSelectMenu?.() && typeof id === 'string' && id.startsWith(IDS.select) && nonce(id.slice(IDS.select.length));
  if ((!isPublic && !selected) || ![interaction.id, interaction.guildId, interaction.channelId, interaction.user?.id].every(snowflake) ||
      interaction.user.bot || interaction.replied || interaction.deferred) return false;
  const dir = dataDirectory(options);
  const acknowledgement = interaction.deferReply({ flags: MessageFlags.Ephemeral })
    .then(() => ({ ok: true }), error => ({ ok: false, error }));
  return lock(dir + ':member-hub-user:' + interaction.user.id, async () => {
    try {
      const ack = await acknowledgement;
      if (!ack.ok) return true;
      options = { ...options, locale: await getUserLocale(interaction.guildId, interaction.user.id, { dataDir: dir }) };
      if (selected) await selectRoles(interaction, dir, id.slice(IDS.select.length), options);
      else if (id === IDS.roles) await chooseRoles(interaction, dir, options);
      else if (id === IDS.rules) await acceptRules(interaction, dir, options);
      else if (id === IDS.profile) await showProfile(interaction, dir, options);
      else {
        const context = await publicSource(interaction, dir);
        const emojiIds = await readEmojiIds(dir, context.guild);
        await answer(interaction, id === IDS.icons ? buildIconGuide(emojiIds) : buildServerGuide({ channels: context.layout.channelIds, emojiIds, locale: options.locale }));
      }
    } catch (error) {
      const code = safeCode(error, EXTRA_CODES);
      const notice = interactionFailure(id, code);
      await answer(interaction, buildMemberStatus(notice.text, {}, notice.title)).catch(() => {});
    }
    return true;
  });
}

module.exports = { provisionMemberHub, handleMemberHubInteraction };

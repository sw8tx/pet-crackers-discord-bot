'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  ApplicationCommandManager, ApplicationCommandType, ApplicationCommandOptionType,
  MessageFlags, MessageType, PermissionFlagsBits: P, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder,
} = require('discord.js');
const { LEVEL_ROLES, validateLevelRoleState } = require('./level-roles.cjs');
const { assertRoleChannelSafety, assertRoleMutationSafety } = require('./role-safety.cjs');
const { brandedBanner } = require('./community-theme.cjs');
const {
  dataDirectory, readJson, writeJson, lock, problem, snowflake, nonce, object, now, loadLayout,
} = require('./community-core.cjs');

const LEVELING_VERSION = 'pet-crackers-leveling-1';
const XP_PER_MESSAGE = 15;
const XP_COOLDOWN_MS = 60_000;
const MAX_LEVEL = 100;
const MAX_XP = 100 * MAX_LEVEL ** 2;
const MAX_MESSAGE_AGE_MS = 120_000;
const MAX_MEMBERS = 25_000;
const MAX_ROLE_RECONCILES = 5;
const STATE_LIMIT = 32 * 1024 * 1024;
const MILESTONES = LEVEL_ROLES.map(role => role.level);
const COMMANDS = Object.freeze([
  Object.freeze({
    type: ApplicationCommandType.ChatInput, name: 'rank',
    description: 'Show a Pet Crackers community rank.',
    defaultMemberPermissions: null, nsfw: false,
    options: [{ type: ApplicationCommandOptionType.User, name: 'member', description: 'The member whose rank you want to see.', required: false }],
  }),
  Object.freeze({
    type: ApplicationCommandType.ChatInput, name: 'leaderboard',
    description: 'Show the Pet Crackers community XP leaderboard.',
    defaultMemberPermissions: null, nsfw: false, options: [],
  }),
]);
const COMMAND_NAMES = new Set(COMMANDS.map(command => command.name));
const SAFE_CODES = new Set([
  'STATE_INVALID', 'STATE_WRITE_FAILED', 'STATE_CAPACITY', 'LAYOUT_PENDING', 'SAVED_GUILD_UNAVAILABLE',
  'GUILD_BINDING_CONFLICT', 'BOT_BINDING_CONFLICT', 'LEVEL_ROLES_PENDING', 'SAVED_ROLE_UNAVAILABLE',
  'ROLE_NAME_CONFLICT', 'ROLE_HIERARCHY', 'ROLE_STATE_UNCERTAIN', 'ROLE_ACCESS_CONFLICT', 'MISSING_PERMISSIONS',
  'COMMAND_NAME_CONFLICT', 'COMMAND_STATE_UNCERTAIN', 'SAVED_COMMAND_UNAVAILABLE',
  'DISCORD_PERMISSION_DENIED', 'LEVELING_RATE_LIMITED', 'LEVELING_RETRY_PENDING', 'MEMBER_UNAVAILABLE',
]);

function safeCode(error) {
  if (SAFE_CODES.has(error?.code)) return error.code;
  if (error?.status === 403 || [50001, 50013].includes(Number(error?.code))) return 'DISCORD_PERMISSION_DENIED';
  if (error?.status === 429 || Number(error?.code) === 429) return 'LEVELING_RATE_LIMITED';
  if (Number(error?.code) === 10007) return 'MEMBER_UNAVAILABLE';
  return 'LEVELING_RETRY_PENDING';
}
function integer(value, max = Number.MAX_SAFE_INTEGER) { return Number.isSafeInteger(value) && value >= 0 && value <= max; }
function levelForXp(xp) {
  if (!integer(xp)) throw new TypeError('XP must be a non-negative safe integer.');
  return Math.min(MAX_LEVEL, Math.floor(Math.sqrt(xp / 100)));
}
function xpForLevel(level) {
  if (!integer(level, MAX_LEVEL)) throw new TypeError('Level must be an integer from 0 to 100.');
  return 100 * level ** 2;
}
function milestoneForLevel(level) { return MILESTONES.findLast(value => value <= level) ?? null; }
function progressForXp(xp) {
  const level = levelForXp(xp);
  const levelStartXp = xpForLevel(level);
  const nextLevel = level === MAX_LEVEL ? null : level + 1;
  const nextLevelXp = nextLevel === null ? null : xpForLevel(nextLevel);
  const nextMilestone = MILESTONES.find(value => value > level) ?? null;
  return {
    xp, level, levelStartXp, nextLevel, nextLevelXp,
    xpToNextLevel: nextLevelXp === null ? null : nextLevelXp - xp,
    levelProgressPercent: nextLevelXp === null ? 100 : Math.floor(100 * (xp - levelStartXp) / (nextLevelXp - levelStartXp)),
    earnedMilestone: milestoneForLevel(level), nextMilestone,
    xpToNextMilestone: nextMilestone === null ? null : xpForLevel(nextMilestone) - xp,
  };
}
function filename(dir) { return path.join(dir, 'leveling.json'); }
function recoveryFilename(dir) { return path.join(dir, 'leveling-recovery.json'); }
function blankMember() {
  return { xp: 0, lastMessageId: null, lastAwardAt: 0, ownedRoleIds: [], roleAttempt: null, roleWork: false, nextRoleRetryAt: 0, roleFailures: 0 };
}
function newState(context, timestamp) {
  return {
    schema: 1, version: LEVELING_VERSION, guildId: context.guild.id, botId: context.botId,
    activatedAt: timestamp, commands: {}, members: {},
  };
}
function validateState(state, context) {
  if (!object(state) || state.schema !== 1 || state.version !== LEVELING_VERSION ||
      !snowflake(state.guildId) || !snowflake(state.botId) || !integer(state.activatedAt) ||
      !object(state.commands) || !object(state.members) || Object.keys(state.members).length > MAX_MEMBERS) throw problem('STATE_INVALID');
  if (state.guildId !== context.guild.id) throw problem('GUILD_BINDING_CONFLICT');
  if (state.botId !== context.botId) throw problem('BOT_BINDING_CONFLICT');
  if (state.recoveryId !== undefined && !nonce(state.recoveryId)) throw problem('STATE_INVALID');
  const commandIds = new Set();
  for (const [name, command] of Object.entries(state.commands)) {
    if (!COMMAND_NAMES.has(name) || !object(command) || !snowflake(command.id) ||
        !/^[a-f0-9]{64}$/.test(command.signature) || commandIds.has(command.id)) throw problem('STATE_INVALID');
    commandIds.add(command.id);
  }
  for (const [id, member] of Object.entries(state.members)) {
    if (!snowflake(id) || id === state.botId || !object(member) || !integer(member.xp, MAX_XP) ||
        (member.lastMessageId !== null && !snowflake(member.lastMessageId)) || !integer(member.lastAwardAt) ||
        !Array.isArray(member.ownedRoleIds) || member.ownedRoleIds.length > MILESTONES.length ||
        member.ownedRoleIds.some(roleId => !snowflake(roleId) || roleId === state.guildId) || new Set(member.ownedRoleIds).size !== member.ownedRoleIds.length ||
        typeof member.roleWork !== 'boolean' || !integer(member.nextRoleRetryAt) || !integer(member.roleFailures, 8)) throw problem('STATE_INVALID');
    if (member.roleAttempt !== null && (!object(member.roleAttempt) ||
        !['add', 'remove'].includes(member.roleAttempt.kind) || !snowflake(member.roleAttempt.roleId) ||
        member.roleAttempt.roleId === state.guildId || !integer(member.roleAttempt.issuedAt) || !member.roleWork ||
        (member.roleAttempt.kind === 'remove') !== member.ownedRoleIds.includes(member.roleAttempt.roleId))) throw problem('STATE_INVALID');
  }
  return state;
}
async function saveState(dir, state) {
  try { await writeJson(filename(dir), state); }
  catch { throw problem('STATE_WRITE_FAILED'); }
}
async function getState(dir, context, timestamp, create = false) {
  const saved = await readJson(filename(dir), STATE_LIMIT);
  if (saved !== null) return validateState(saved, context);
  if (!create) throw problem('LAYOUT_PENDING');
  // An accepted one-time cloud recovery remains evidence of prior XP state,
  // even if its commands or index are removed later. Never repeat the reset.
  let priorRecovery;
  try { priorRecovery = await fs.lstat(recoveryFilename(dir)); }
  catch (error) { if (error.code !== 'ENOENT') throw problem('STATE_INVALID'); }
  if (priorRecovery) throw problem('STATE_INVALID');
  await assertFreshInstall(context);
  const state = newState(context, timestamp);
  await saveState(dir, state);
  return state;
}

async function readRecoveryJson(file, max) {
  let stat;
  try { stat = await fs.lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw problem('STATE_INVALID'); }
  if (!stat.isFile() || stat.size > max) throw problem('STATE_INVALID');
  const value = await readJson(file, max);
  if (value === null) throw problem('STATE_INVALID');
  return value;
}
function recoveryBinding(client, context, options) {
  if (client.user?.id !== context.botId || client.application?.id !== context.botId ||
      (options.expectedBotId !== undefined && options.expectedBotId !== context.botId)) throw problem('BOT_BINDING_CONFLICT');
  if (options.expectedGuildId !== undefined && options.expectedGuildId !== context.guild.id) throw problem('GUILD_BINDING_CONFLICT');
}
function validateRecovery(receipt, context, recoveryId) {
  if (!object(receipt) || receipt.schema !== 1 || receipt.kind !== 'cloud-xp-fresh-start' ||
      !nonce(receipt.recoveryId) || receipt.recoveryId !== recoveryId || !integer(receipt.activatedAt) ||
      typeof receipt.initialStateSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.initialStateSha256) ||
      receipt.guildId !== context.guild.id || receipt.botId !== context.botId) throw problem('STATE_INVALID');
  return receipt;
}
function recoveryCommitCheck(options) {
  const result = options.assertCanCommit();
  if (result && typeof result.then === 'function') {
    void Promise.resolve(result).catch(() => {});
    throw problem('STATE_INVALID');
  }
  if (result !== undefined && result !== true) throw problem('STATE_INVALID');
}
async function writeExclusive(file, bytes) {
  const handle = await fs.open(file, 'wx', 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); }
  finally { await handle.close(); }
}
function stateDigest(state) { return crypto.createHash('sha256').update(JSON.stringify(state, null, 2) + '\n').digest('hex'); }

// Explicit operational recovery only: normal provisioning never calls this.
// A caller must supply one reviewed request nonce and a bounded commit guard.
// This restores new XP operation, not the unavailable Windows member history.
async function initializeFreshXpAfterCloudMove(client, options = {}) {
  if (!nonce(options.recoveryId) || typeof options.assertCanCommit !== 'function') {
    throw problem('STATE_INVALID');
  }
  const dir = dataDirectory(options);
  return lock(filename(dir), async () => {
    const context = await loadLayout(client, dir);
    recoveryBinding(client, context, options);
    const directory = await fs.lstat(dir);
    if (!directory.isDirectory()) throw problem('STATE_INVALID');
    const receipt = await readRecoveryJson(recoveryFilename(dir), 4096);
    if (receipt) validateRecovery(receipt, context, options.recoveryId);
    const existing = await readRecoveryJson(filename(dir), STATE_LIMIT);
    if (existing) {
      validateState(existing, context);
      if (receipt && (existing.recoveryId !== receipt.recoveryId || existing.activatedAt !== receipt.activatedAt)) throw problem('STATE_INVALID');
      return { status: receipt ? 'already-initialized' : 'existing-state-preserved' };
    }
    // Even an interrupted first write consumes this operation. Only a present,
    // exact result can reconcile a lost write response; absence proves nothing.
    if (receipt) throw problem('XP_RECOVERY_ALREADY_ATTEMPTED');
    const guild = await context.guild.fetch();
    if (!guild || guild.id !== context.guild.id || guild.available === false) throw problem('GUILD_BINDING_CONFLICT');
    const commands = await guild.commands.fetch();
    if (!commands || typeof commands.entries !== 'function' || typeof commands.values !== 'function') throw problem('COMMAND_STATE_UNCERTAIN');
    const listed = [...commands.entries()];
    if (listed.length > 1000 || listed.some(([id, command]) => !snowflake(id) || command?.id !== id ||
        !commandBelongs(command, context) || typeof command.name !== 'string' || !command.name.length)) throw problem('COMMAND_STATE_UNCERTAIN');
    const state = newState(context, now(options));
    state.recoveryId = options.recoveryId;
    for (const spec of COMMANDS) {
      const matches = listed.map(([, command]) => command).filter(command => command.name === spec.name);
      if (matches.length > 1 || (matches.length && commandSignature(matches[0]) !== commandSignature(spec))) throw problem('COMMAND_NAME_CONFLICT');
      if (matches.length) state.commands[spec.name] = { id: matches[0].id, signature: commandSignature(spec) };
    }
    if (!Object.keys(state.commands).length) return { status: 'not-required' };
    const current = await loadLayout(client, dir);
    recoveryBinding(client, current, options);
    if (current.guild.id !== context.guild.id || current.botId !== context.botId ||
        JSON.stringify(current.layout) !== JSON.stringify(context.layout)) throw problem('GUILD_BINDING_CONFLICT');
    const appeared = await readRecoveryJson(filename(dir), STATE_LIMIT);
    if (appeared) { validateState(appeared, current); return { status: 'existing-state-preserved' }; }
    const accepted = { schema: 1, kind: 'cloud-xp-fresh-start', recoveryId: options.recoveryId,
      guildId: context.guild.id, botId: context.botId, activatedAt: state.activatedAt, initialStateSha256: stateDigest(state) };
    recoveryCommitCheck(options);
    try { await writeExclusive(recoveryFilename(dir), JSON.stringify(accepted, null, 2) + '\n'); }
    catch (error) { throw problem(error.code === 'EEXIST' ? 'XP_RECOVERY_ALREADY_ATTEMPTED' : 'STATE_WRITE_FAILED'); }
    const temporary = filename(dir) + '.recovery-' + crypto.randomBytes(12).toString('hex') + '.tmp';
    try {
      await writeExclusive(temporary, JSON.stringify(state, null, 2) + '\n');
      recoveryCommitCheck(options);
      // link creates the final name only if absent. rename would overwrite an
      // index that appeared concurrently after the last local check.
      await fs.link(temporary, filename(dir));
    } catch {
      const written = await readRecoveryJson(filename(dir), STATE_LIMIT);
      if (written && stateDigest(written) === accepted.initialStateSha256) {
        validateState(written, context);
        return { status: 'initialized', recoveredWrite: true };
      }
      throw problem('XP_RECOVERY_WRITE_UNCERTAIN');
    } finally { await fs.unlink(temporary).catch(() => {}); }
    return { status: 'initialized' };
  });
}
async function readMemberProgress(client, options = {}) {
  const userId = options.userId;
  if (!snowflake(userId) || userId === client.user?.id) throw problem('STATE_INVALID');
  const dir = dataDirectory(options);
  const context = await loadLayout(client, dir);
  // Read an atomic saved snapshot without joining a network-bound XP/role
  // queue. Never initialize state, register commands or reconcile roles here.
  const state = await getState(dir, context, 0);
  const member = state.members[userId];
  return Object.freeze({ guildId: state.guildId, userId,
    ...progressForXp(member?.xp ?? 0), roleUpdatePending: member?.roleWork ?? false });
}

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (!object(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, sorted(value[key])]));
}
function commandSignature(command) {
  // Pass only registration fields. An SDK ApplicationCommand also has toJSON(),
  // which serializes its guild/permission managers rather than a registration
  // payload; transformCommand would otherwise choose that incompatible branch.
  const value = ApplicationCommandManager.transformCommand({
    type: command.type, name: command.name, description: command.description,
    options: command.options, nsfw: command.nsfw,
    defaultMemberPermissions: command.defaultMemberPermissions ?? command.default_member_permissions ?? null,
    nameLocalizations: command.nameLocalizations ?? command.name_localizations,
    descriptionLocalizations: command.descriptionLocalizations ?? command.description_localizations,
    contexts: command.contexts, integrationTypes: command.integrationTypes ?? command.integration_types,
    handler: command.handler,
  });
  const normalizeOption = option => ({
    type: option.type, name: option.name, description: option.description ?? '',
    name_localizations: option.name_localizations ?? {}, description_localizations: option.description_localizations ?? {},
    required: option.required ?? false, autocomplete: option.autocomplete ?? false,
    choices: (option.choices ?? []).map(choice => ({ name: choice.name, value: choice.value, name_localizations: choice.name_localizations ?? {} })),
    options: (option.options ?? []).map(normalizeOption), channel_types: option.channel_types ?? [], file_types: option.file_types ?? [],
    min_value: option.min_value ?? null, max_value: option.max_value ?? null,
    min_length: option.min_length ?? null, max_length: option.max_length ?? null,
  });
  const canonical = {
    type: value.type ?? ApplicationCommandType.ChatInput, name: value.name, description: value.description,
    options: (value.options ?? []).map(normalizeOption), nsfw: value.nsfw ?? false,
    default_member_permissions: value.default_member_permissions ?? null,
    name_localizations: value.name_localizations ?? {}, description_localizations: value.description_localizations ?? {},
    contexts: value.contexts ?? [], integration_types: value.integration_types ?? [], handler: value.handler ?? null,
  };
  return crypto.createHash('sha256').update(JSON.stringify(sorted(canonical))).digest('hex');
}
function commandBelongs(command, context) {
  return command && snowflake(command.id) && command.applicationId === context.botId && command.guildId === context.guild.id;
}
async function assertFreshInstall(context) {
  const commands = await context.guild.commands.fetch();
  if (!commands || typeof commands.entries !== 'function' || typeof commands.values !== 'function') throw problem('COMMAND_STATE_UNCERTAIN');
  for (const [id, command] of commands.entries()) {
    if (!snowflake(id) || command?.id !== id || !commandBelongs(command, context) ||
        typeof command.name !== 'string' || !command.name.length) throw problem('COMMAND_STATE_UNCERTAIN');
  }
  // A surviving owned command is evidence that this feature was installed.
  // Missing XP cannot be reconstructed as an empty index from command names.
  for (const spec of COMMANDS) {
    const matches = [...commands.values()].filter(command => command?.name === spec.name);
    if (!matches.length) continue;
    if (matches.length === 1 && commandBelongs(matches[0], context) &&
        commandSignature(matches[0]) === commandSignature(spec)) throw problem('STATE_INVALID');
    throw problem('COMMAND_NAME_CONFLICT');
  }
}
async function reconcileCommands(dir, state, context) {
  const commands = await context.guild.commands.fetch();
  if (!commands || typeof commands.values !== 'function') throw problem('COMMAND_STATE_UNCERTAIN');
  const existing = new Map();
  // Preflight both reserved names before any creation/edit. Never bulk-register
  // commands: other features and integrations keep their own commands intact.
  for (const spec of COMMANDS) {
    const matches = [...commands.values()].filter(command => command?.name === spec.name);
    if (matches.length > 1 || matches.some(command => !commandBelongs(command, context))) throw problem('COMMAND_NAME_CONFLICT');
    const found = matches[0];
    const saved = state.commands[spec.name];
    if (saved && !found) throw problem('SAVED_COMMAND_UNAVAILABLE');
    if (saved && found?.id !== saved.id) throw problem('COMMAND_NAME_CONFLICT');
    if (found) {
      const signature = commandSignature(found);
      if (signature !== commandSignature(spec) && signature !== saved?.signature) throw problem('COMMAND_NAME_CONFLICT');
      existing.set(spec.name, { command: found, signature });
    }
  }
  for (const spec of COMMANDS) {
    const desiredSignature = commandSignature(spec);
    const found = existing.get(spec.name);
    let command = found?.command;
    if (!command) command = await context.guild.commands.create(spec);
    else if (found.signature !== desiredSignature) command = await context.guild.commands.edit(command.id, spec);
    if (!commandBelongs(command, context) || command.name !== spec.name || commandSignature(command) !== desiredSignature) throw problem('COMMAND_STATE_UNCERTAIN');
    state.commands[spec.name] = { id: command.id, signature: desiredSignature };
    // A lost successful POST is recoverable on the next fresh list by its exact
    // application/guild, name, and configuration. It never resets other commands.
    await saveState(dir, state);
  }
}

async function readRoleBindings(dir, context) {
  const state = await readJson(path.join(dir, 'level-roles.json'), 32768);
  if (!state) throw problem('LEVEL_ROLES_PENDING');
  validateLevelRoleState(state);
  if (state.guildId !== context.guild.id) throw problem('GUILD_BINDING_CONFLICT');
  if (Object.keys(state.roleIds).length !== MILESTONES.length) throw problem('LEVEL_ROLES_PENDING');
  return state.roleIds;
}
function validatePendingRoleAttempt(record, roleIds) {
  if (!record.roleAttempt) return;
  const roleLevel = Object.entries(roleIds).find(([, id]) => id === record.roleAttempt.roleId)?.[0];
  const earned = milestoneForLevel(levelForXp(record.xp));
  // XP never decreases. An interrupted grant may belong to an older earned
  // milestone, but can never justify a future reward. A removal always targets
  // a lower role already owned by this module, never a manual or current role.
  if (roleLevel === undefined || earned === null || Number(roleLevel) > earned ||
      (record.roleAttempt.kind === 'remove' && Number(roleLevel) >= earned)) throw problem('STATE_INVALID');
}
async function validateSavedRoleAttempts(dir, context, state) {
  const pending = Object.values(state.members).filter(member => member.roleAttempt);
  if (!pending.length) return;
  const roleIds = await readRoleBindings(dir, context);
  for (const record of pending) validatePendingRoleAttempt(record, roleIds);
}
async function roleContext(dir, context) {
  const roleIds = await readRoleBindings(dir, context);
  const ids = Object.values(roleIds);
  const roles = await context.guild.roles.fetch();
  if (!roles || typeof roles.values !== 'function' || !roles.has(context.guild.id)) throw problem('ROLE_STATE_UNCERTAIN');
  const byId = new Map();
  for (const role of roles.values()) {
    if (!role || !snowflake(role.id) || typeof role.name !== 'string' || byId.has(role.id) ||
        (role.guild?.id !== undefined && role.guild.id !== context.guild.id)) throw problem('ROLE_STATE_UNCERTAIN');
    byId.set(role.id, role);
  }
  const me = await context.guild.members.fetchMe({ force: true });
  if (!me || me.id !== context.botId || !me.permissions?.has(P.ManageRoles)) throw problem('MISSING_PERMISSIONS');
  for (const spec of LEVEL_ROLES) {
    const role = byId.get(roleIds[String(spec.level)]);
    if (!role) throw problem('SAVED_ROLE_UNAVAILABLE');
    const sameName = [...byId.values()].filter(candidate => candidate.name === spec.name);
    if (sameName.length !== 1 || sameName[0].id !== role.id || role.name !== spec.name ||
        role.managed !== false || role.permissions?.bitfield !== 0n) throw problem('ROLE_NAME_CONFLICT');
    if (typeof me.roles?.highest?.comparePositionTo !== 'function' || me.roles.highest.comparePositionTo(role) <= 0) throw problem('ROLE_HIERARCHY');
  }
  await assertRoleChannelSafety(context.guild, ids, [context.layout.channelIds.general, context.layout.channelIds.media].filter(snowflake));
  return { ...context, me, roleIds, byId };
}
function desiredRole(member, roles) {
  const milestone = milestoneForLevel(levelForXp(member.xp));
  return milestone === null ? null : roles.roleIds[String(milestone)];
}
async function reconcileMember(dir, state, roles, userId, timestamp) {
  const record = state.members[userId];
  const knownIds = new Set(Object.values(roles.roleIds));
  if (record.ownedRoleIds.some(id => !knownIds.has(id)) || (record.roleAttempt && !knownIds.has(record.roleAttempt.roleId))) throw problem('ROLE_STATE_UNCERTAIN');
  validatePendingRoleAttempt(record, roles.roleIds);
  const member = await roles.guild.members.fetch({ user: userId, force: true, cache: false });
  if (!member || member.id !== userId || member.user?.bot || member.guild?.id !== roles.guild.id ||
      !member.roles?.cache || typeof member.roles.cache.has !== 'function') throw problem('MEMBER_UNAVAILABLE');
  const currentRoles = new Set(member.roles.cache.keys());
  // Ownership is established only after an absent-role snapshot followed by our
  // persisted PUT intent. Pre-existing/manual milestone roles are never adopted.
  if (record.roleAttempt?.kind === 'add' && currentRoles.has(record.roleAttempt.roleId)) {
    if (!record.ownedRoleIds.includes(record.roleAttempt.roleId)) record.ownedRoleIds.push(record.roleAttempt.roleId);
    record.roleAttempt = null;
  } else if (record.roleAttempt?.kind === 'remove' && !currentRoles.has(record.roleAttempt.roleId)) {
    record.ownedRoleIds = record.ownedRoleIds.filter(id => id !== record.roleAttempt.roleId);
    record.roleAttempt = null;
  }
  record.ownedRoleIds = record.ownedRoleIds.filter(id => currentRoles.has(id) || record.roleAttempt?.roleId === id);
  await saveState(dir, state);
  const target = desiredRole(record, roles);
  const levelById = new Map(Object.entries(roles.roleIds).map(([level, id]) => [id, Number(level)]));
  const mutate = async (kind, roleId) => {
    // A grant or lower-role cleanup must not use a channel snapshot from an
    // earlier member in the retry batch, or from before the previous mutation.
    const safety = await assertRoleMutationSafety(roles.guild, { botId: roles.botId,
      roles: LEVEL_ROLES.map(spec => ({ id: roles.roleIds[String(spec.level)], name: spec.name })),
      sourceIds: [roles.layout.channelIds.general, roles.layout.channelIds.media].filter(snowflake) });
    // Every attempted mutation is durable before dispatch; singular roles use
    // Discord's idempotent PUT/DELETE routes, never member.roles.set().
    const previousAttempt = record.roleAttempt;
    record.roleAttempt = { kind, roleId, issuedAt: timestamp };
    await saveState(dir, state);
    try { safety.assertCurrent(); }
    catch (error) {
      // Gateway role/channel changes can arrive while the intent is written.
      // This attempt has not been sent. Retain any older uncertain attempt,
      // without claiming a fresh PUT/DELETE which never left this process.
      record.roleAttempt = previousAttempt;
      await saveState(dir, state);
      throw error;
    }
    try { await member.roles[kind](roleId, 'Pet Crackers earned community level'); }
    catch (error) {
      // A definitive rejection cannot establish ownership on a later manual add.
      if ([400, 401, 403, 404, 405, 413, 415, 422, 429].includes(Number(error?.status))) {
        record.roleAttempt = null;
        await saveState(dir, state);
      }
      throw error;
    }
    if (kind === 'add') {
      currentRoles.add(roleId);
      if (!record.ownedRoleIds.includes(roleId)) record.ownedRoleIds.push(roleId);
    } else {
      currentRoles.delete(roleId);
      record.ownedRoleIds = record.ownedRoleIds.filter(id => id !== roleId);
    }
    record.roleAttempt = null;
    await saveState(dir, state);
  };
  // Resolve a previous uncertain operation before planning new work. XP may
  // have advanced again since it was queued, so clean up only lower owned roles.
  if (record.roleAttempt) await mutate(record.roleAttempt.kind, record.roleAttempt.roleId);
  if (target && !currentRoles.has(target)) await mutate('add', target);
  if (target) {
    for (const roleId of [...record.ownedRoleIds]) {
      if (roleId !== target && levelById.get(roleId) < levelById.get(target)) await mutate('remove', roleId);
    }
  }
  record.roleWork = false;
  record.roleFailures = 0;
  record.nextRoleRetryAt = 0;
  await saveState(dir, state);
}
async function retryMember(dir, state, roles, id, timestamp) {
  try { await reconcileMember(dir, state, roles, id, timestamp); return null; }
  catch (error) {
    const record = state.members[id];
    record.roleWork = true;
    record.roleFailures = Math.min(8, record.roleFailures + 1);
    record.nextRoleRetryAt = timestamp + Math.min(15 * 60_000, 30_000 * 2 ** (record.roleFailures - 1));
    await saveState(dir, state);
    return safeCode(error);
  }
}

async function provisionLeveling(client, options = {}) {
  const result = { status: 'pending', version: LEVELING_VERSION, guildId: null, reconciled: 0 };
  const dir = dataDirectory(options);
  try {
    await lock(filename(dir), async () => {
      const timestamp = now(options);
      const context = await loadLayout(client, dir);
      result.guildId = context.guild.id;
      const state = await getState(dir, context, timestamp, true);
      await validateSavedRoleAttempts(dir, context, state);
      try { await reconcileCommands(dir, state, context); }
      catch (error) {
        // A missing/manually changed command is not permission to repair it,
        // but it must not strand already earned and durably queued roles.
        // Storage failures still stop all further work before another write.
        const code = safeCode(error);
        if (['STATE_INVALID', 'STATE_WRITE_FAILED'].includes(code)) throw error;
        result.code = code;
      }
      const pending = Object.entries(state.members).filter(([, member]) => member.roleWork);
      const due = pending.filter(([, member]) => member.nextRoleRetryAt <= timestamp)
        .sort((a, b) => a[1].nextRoleRetryAt - b[1].nextRoleRetryAt || a[0].localeCompare(b[0])).slice(0, MAX_ROLE_RECONCILES);
      if (due.length) {
        const roles = await roleContext(dir, context);
        for (const [id] of due) {
          const code = await retryMember(dir, state, roles, id, timestamp);
          if (code) result.code ||= code;
          else result.reconciled++;
        }
      }
      result.pendingRoles = Object.values(state.members).filter(member => member.roleWork).length;
      result.status = result.code || result.pendingRoles ? 'pending' : 'complete';
      if (result.pendingRoles && !result.code) result.code = 'LEVELING_RETRY_PENDING';
    });
  } catch (error) { result.code = safeCode(error); }
  await writeJson(path.join(dir, 'leveling-status.json'), { ...result, updatedAt: new Date(now(options)).toISOString() }).catch(() => {});
  return result;
}

async function handleXpMessage(message, options = {}) {
  // Never read message.content. GuildMessages is sufficient for these metadata
  // checks; no privileged Message Content or Guild Members intent is needed.
  if (!message?.guildId || !snowflake(message.id) || !snowflake(message.author?.id) ||
      message.author.bot !== false || message.webhookId || message.system ||
      ![MessageType.Default, MessageType.Reply].includes(message.type) || message.partial) return false;
  const timestamp = now(options);
  const createdAt = message.createdTimestamp;
  if (!integer(createdAt) || createdAt < timestamp - MAX_MESSAGE_AGE_MS || createdAt > timestamp + 5_000) return false;
  const dir = dataDirectory(options);
  let result = { handled: true, awarded: 0 };
  try {
    await lock(filename(dir), async () => {
      const context = await loadLayout(message.client, dir);
      if (context.guild.id !== message.guildId ||
          ![context.layout.channelIds.general, context.layout.channelIds.media].includes(message.channelId)) { result = false; return; }
      const state = await getState(dir, context, timestamp);
      await validateSavedRoleAttempts(dir, context, state);
      if (createdAt < state.activatedAt || message.author.id === state.botId) { result = false; return; }
      const record = state.members[message.author.id] || blankMember();
      if (record.lastMessageId && BigInt(message.id) <= BigInt(record.lastMessageId)) { result = false; return; }
      if (!state.members[message.author.id] && Object.keys(state.members).length >= MAX_MEMBERS) throw problem('STATE_CAPACITY');
      state.members[message.author.id] = record;
      record.lastMessageId = message.id;
      const oldMilestone = milestoneForLevel(levelForXp(record.xp));
      if (record.lastAwardAt === 0 || timestamp - record.lastAwardAt >= XP_COOLDOWN_MS) {
        result.awarded = Math.min(XP_PER_MESSAGE, MAX_XP - record.xp);
        record.xp += result.awarded;
        record.lastAwardAt = timestamp;
      }
      const newMilestone = milestoneForLevel(levelForXp(record.xp));
      if (newMilestone !== oldMilestone) { record.roleWork = true; record.nextRoleRetryAt = 0; }
      // Includes cooldown messages: their watermark must survive restarts so a
      // replay cannot become an award once the cooldown has expired.
      await saveState(dir, state);
      result.level = levelForXp(record.xp);
      if (record.roleWork && record.nextRoleRetryAt <= timestamp) {
        try {
          const roles = await roleContext(dir, context);
          const code = await retryMember(dir, state, roles, message.author.id, timestamp);
          if (code) result.code = code;
        } catch (error) {
          record.roleFailures = Math.min(8, record.roleFailures + 1);
          record.nextRoleRetryAt = timestamp + Math.min(15 * 60_000, 30_000 * 2 ** (record.roleFailures - 1));
          await saveState(dir, state);
          result.code = safeCode(error);
        }
      }
    });
  } catch (error) { result = { handled: true, awarded: 0, code: safeCode(error) }; }
  return result;
}

function text(content) { return new TextDisplayBuilder().setContent(content); }
function separator() { return new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small); }
function response(components) {
  return { flags: MessageFlags.IsComponentsV2, components: components.map(component => component.toJSON()), allowedMentions: { parse: [], repliedUser: false } };
}
function number(value) { return value.toLocaleString('en-US'); }
function buildRank(userId, xp, channels = {}) {
  const progress = progressForXp(xp);
  const { level, earnedMilestone: milestone, nextMilestone } = progress;
  const filled = Math.floor(progress.levelProgressPercent / 10);
  const bar = '▰'.repeat(filled) + '▱'.repeat(10 - filled);
  return response([
    text('## 🌟 Community Rank'),
    brandedBanner('levels'),
    text(`<@${userId}>\n**Level ${level}** · **${number(xp)} XP**\n${bar}\n${level === MAX_LEVEL ? 'Maximum level reached — amazing dedication!' : `${number(progress.xpToNextLevel)} XP until Level ${progress.nextLevel}.`}`),
    separator(),
    text(`🏅 **Earned milestone:** ${milestone === null ? 'Your first milestone is Level 1.' : `Level ${milestone}`}\n${nextMilestone ? `🎯 **Next milestone:** Level ${nextMilestone} · ${number(progress.xpToNextMilestone)} XP to go.` : '💎 You have reached every level milestone.'}`),
    text(`-# Earn 15 XP per eligible message in ${snowflake(channels.general) ? `<#${channels.general}>` : 'general'} or ${snowflake(channels.media) ? `<#${channels.media}>` : 'media'}, at most once per minute. Discord community levels are separate from in-game progress.`),
  ]);
}
function buildLeaderboard(members) {
  const entries = Object.entries(members).filter(([, member]) => member.xp > 0)
    .sort((a, b) => b[1].xp - a[1].xp || a[0].localeCompare(b[0])).slice(0, 10);
  const medals = ['🥇', '🥈', '🥉'];
  return response([
    text('## 🏆 Community Leaderboard'),
    brandedBanner('leaderboard'),
    text(entries.length ? entries.map(([id, member], index) => `${medals[index] || `**${index + 1}.**`} <@${id}> — **Level ${levelForXp(member.xp)}** · ${number(member.xp)} XP`).join('\n') : 'The first page is yours to write. Chat in general or share in media to start earning XP!'),
    separator(),
    text('-# Top 10 members by community XP. Use /rank to check your progress. In-game progress is separate.'),
  ]);
}
async function handleLevelInteraction(interaction, options = {}) {
  if (!interaction?.isChatInputCommand?.() || !COMMAND_NAMES.has(interaction.commandName)) return false;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    const dir = dataDirectory(options);
    const context = await loadLayout(interaction.client, dir);
    if (interaction.guildId !== context.guild.id) throw problem('GUILD_BINDING_CONFLICT');
    const state = await getState(dir, context, now(options));
    if (state.commands[interaction.commandName]?.id !== interaction.commandId) throw problem('COMMAND_NAME_CONFLICT');
    let payload;
    if (interaction.commandName === 'rank') {
      const user = interaction.options.getUser('member') || interaction.user;
      if (!snowflake(user?.id)) throw problem('STATE_INVALID');
      payload = user.bot ? response([text('## 🤖 Community Rank'), text('Bots do not earn community XP.')])
        : buildRank(user.id, state.members[user.id]?.xp ?? 0, context.layout.channelIds);
    } else payload = buildLeaderboard(state.members);
    await interaction.editReply(payload);
  } catch (error) {
    const code = safeCode(error);
    await interaction.editReply(response([
      text('## 🌟 Community Levels'),
      text(code === 'GUILD_BINDING_CONFLICT' ? 'Use this command in the Pet Crackers server.' : 'Community levels are not ready right now. Please try again shortly.'),
    ])).catch(() => {});
  }
  return true;
}

module.exports = {
  LEVELING_VERSION, XP_PER_MESSAGE, XP_COOLDOWN_MS, COMMANDS,
  levelForXp, xpForLevel, milestoneForLevel, buildRank, buildLeaderboard,
  provisionLeveling, handleXpMessage, handleLevelInteraction, readMemberProgress, initializeFreshXpAfterCloudMove,
};

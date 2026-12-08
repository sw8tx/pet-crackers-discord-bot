'use strict';

const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { ChannelType, OverwriteType, PermissionFlagsBits: P } = require('discord.js');
const { object, snowflake, readJson, now } = require('./community-core.cjs');
const { LAYOUT, validateLayoutState } = require('./layout-state.cjs');
const { LEVEL_ROLES, validateLevelRoleState } = require('./level-roles.cjs');
const { validateManifest, validateEmojiImportState } = require('./emoji-import.cjs');
const manifest = require('./emoji-manifest.json');

const SETUP_TIMEOUT_MS = 6000;
const MAX_SNAPSHOT_ITEMS = 1000;
const SETUP_ISSUE_TEXT = Object.freeze({
  state_missing: 'No saved setup binding is available.',
  state_invalid: 'Saved setup data could not be validated. Preserve it for recovery.',
  binding_unavailable: 'A valid saved server binding is required before this check.',
  binding_mismatch: 'The saved setup belongs to a different server or bot.',
  snapshot_unavailable: 'Current server data could not be verified.',
  permission_missing: 'Discord denied this read. Check the bot’s current access.',
  deadline: 'The check reached its time limit. Try Refresh Status shortly.',
  setup_incomplete: 'The saved setup is incomplete; no missing resources were created.',
  saved_unavailable: 'Saved resources were absent from the current server response.',
  name_differs: 'Names differ from the expected setup. Existing names were preserved.',
  type_differs: 'Saved channels have a different channel type.',
  parent_differs: 'Saved channels are outside their saved category.',
  private_channel: 'Saved public destinations are no longer public.',
  role_permissions: 'Level roles have guild permissions and are not safe automatic rewards.',
  role_managed: 'Level roles are managed by an integration.',
  role_hierarchy: 'Level roles are not below the bot’s highest role.',
  role_overwrites: 'Level roles have channel permission overrides; automatic assignment is unsafe.',
  name_conflict: 'An expected role or emoji name is not unique.',
  bot_cannot_manage_roles: 'The bot currently lacks Manage Roles.',
  emoji_unavailable: 'Saved emojis are currently unavailable.',
  emoji_restricted: 'Saved emojis are limited to specific roles.',
  emoji_modified: 'Saved emojis no longer match their imported type or ownership.',
});
const ISSUE_ORDER = new Map(Object.keys(SETUP_ISSUE_TEXT).map((code, index) => [code, index]));
const UNAVAILABLE_CODES = new Set(['state_missing', 'state_invalid', 'binding_unavailable', 'binding_mismatch',
  'snapshot_unavailable', 'permission_missing', 'deadline']);
const GUILD_CHANNEL_TYPES = new Set([ChannelType.GuildText, ChannelType.GuildVoice, ChannelType.GuildCategory,
  ChannelType.GuildAnnouncement, ChannelType.GuildStageVoice, ChannelType.GuildDirectory,
  ChannelType.GuildForum, ChannelType.GuildMedia].filter(Number.isSafeInteger));

function section(expected) {
  return { state: 'unavailable', expected, saved: null, present: null, ready: null, issues: [] };
}
function issue(row, code, count) {
  if (!ISSUE_ORDER.has(code)) throw new TypeError('Unknown setup diagnosis.');
  const found = row.issues.find(item => item.code === code);
  if (found) {
    if (Number.isSafeInteger(count) && count > 0) found.count = Math.min(row.expected, (found.count || 0) + count);
  } else row.issues.push({ code, ...(Number.isSafeInteger(count) && count > 0 ? { count: Math.min(row.expected, count) } : {}) });
}
function finish(row) {
  row.issues.sort((left, right) => ISSUE_ORDER.get(left.code) - ISSUE_ORDER.get(right.code));
  row.state = row.issues.some(item => UNAVAILABLE_CODES.has(item.code)) ? 'unavailable'
    : row.issues.some(item => item.code !== 'setup_incomplete') ? 'attention'
      : row.saved !== row.expected ? 'incomplete' : 'verified';
  return row;
}
function failure(code) { return Object.assign(new Error(code), { code }); }
function readCode(error) {
  if (error?.code === 'SETUP_DEADLINE') return 'deadline';
  if (error?.status === 403 || [50001, 50013].includes(Number(error?.code))) return 'permission_missing';
  return 'snapshot_unavailable';
}
function deadline(timeoutMs) {
  const duration = Number.isSafeInteger(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, SETUP_TIMEOUT_MS) : SETUP_TIMEOUT_MS;
  const until = performance.now() + duration;
  let expired = false;
  return async operation => {
    const remaining = until - performance.now();
    if (expired || remaining <= 0) throw failure('SETUP_DEADLINE');
    let timer;
    try {
      const value = await Promise.race([
        Promise.resolve().then(() => {
          if (expired || performance.now() >= until) throw failure('SETUP_DEADLINE');
          return operation();
        }),
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => { expired = true; reject(failure('SETUP_DEADLINE')); }, remaining);
        }),
      ]);
      if (expired || performance.now() >= until) throw failure('SETUP_DEADLINE');
      return value;
    } finally { clearTimeout(timer); }
  };
}
async function savedState(dir, filename, row, validate, guildId, within) {
  let state;
  try { state = await within(() => readJson(path.join(dir, filename), 32768)); }
  catch (error) { issue(row, error?.code === 'SETUP_DEADLINE' ? 'deadline' : 'state_invalid'); return null; }
  if (!state) { issue(row, 'state_missing'); return null; }
  try { validate(state); }
  catch { issue(row, 'state_invalid'); return null; }
  if (state.guildId !== guildId) { issue(row, 'binding_mismatch'); return null; }
  return state;
}
function collection(value, guildId, kind) {
  if (!value || !Number.isSafeInteger(value.size) || value.size < 0 || value.size > MAX_SNAPSHOT_ITEMS ||
      typeof value.entries !== 'function' || typeof value.get !== 'function' || typeof value.has !== 'function') throw failure('SETUP_SNAPSHOT_INVALID');
  const result = new Map();
  for (const [id, item] of value.entries()) {
    if (!snowflake(id) || !item || item.id !== id || result.has(id) || result.size >= MAX_SNAPSHOT_ITEMS) throw failure('SETUP_SNAPSHOT_INVALID');
    if (kind === 'channels') {
      if (item.guildId !== guildId || !GUILD_CHANNEL_TYPES.has(item.type) || typeof item.name !== 'string' ||
          !object(item.permissionOverwrites?.cache) || typeof item.permissionOverwrites.cache.entries !== 'function' ||
          !Number.isSafeInteger(item.permissionOverwrites.cache.size) || item.permissionOverwrites.cache.size > MAX_SNAPSHOT_ITEMS) throw failure('SETUP_SNAPSHOT_INVALID');
    } else if (item.guild?.id !== guildId || typeof item.name !== 'string') throw failure('SETUP_SNAPSHOT_INVALID');
    if (kind === 'roles' && (typeof item.managed !== 'boolean' || typeof item.permissions?.bitfield !== 'bigint' ||
        item.permissions.bitfield < 0n || !Number.isSafeInteger(item.rawPosition) || item.rawPosition < 0)) throw failure('SETUP_SNAPSHOT_INVALID');
    if (kind === 'emojis' && ((item.animated !== null && typeof item.animated !== 'boolean') ||
        (item.managed !== null && typeof item.managed !== 'boolean') ||
        !Array.isArray(item._roles) || item._roles.length > MAX_SNAPSHOT_ITEMS ||
        item._roles.some(roleId => !snowflake(roleId)) || new Set(item._roles).size !== item._roles.length)) throw failure('SETUP_SNAPSHOT_INVALID');
    result.set(id, item);
  }
  if (result.size !== value.size || (kind === 'roles' && !result.has(guildId))) throw failure('SETUP_SNAPSHOT_INVALID');
  return result;
}
function roleCacheMatches(guild, roles, ids) {
  const cache = guild.roles?.cache;
  if (!cache || typeof cache.get !== 'function') return false;
  return ids.every(id => {
    const fresh = roles.get(id); const cached = cache.get(id);
    return fresh && cached?.id === id && cached.guild?.id === guild.id && cached.name === fresh.name &&
      cached.managed === fresh.managed && cached.permissions?.bitfield === fresh.permissions.bitfield &&
      cached.rawPosition === fresh.rawPosition;
  });
}
function layoutProjection(row, state, channels, guild, roles) {
  row.present = 0;
  row.ready = roles && roleCacheMatches(guild, roles, [guild.id]) ? 0 : null;
  if (row.ready === null) issue(row, 'snapshot_unavailable');
  for (const category of LAYOUT) {
    const entries = [{ key: category.key, name: category.name, type: ChannelType.GuildCategory, id: state.categoryIds[category.key], parent: null },
      ...category.channels.map(spec => ({ ...spec, id: state.channelIds[spec.key], parent: state.categoryIds[category.key] }))];
    for (const spec of entries) {
      if (!spec.id) continue;
      const channel = channels.get(spec.id);
      if (!channel) { issue(row, 'saved_unavailable', 1); continue; }
      row.present++;
      let good = true;
      if (channel.name !== spec.name) { issue(row, 'name_differs', 1); good = false; }
      if (channel.type !== spec.type && !(spec.type === ChannelType.GuildText && channel.type === ChannelType.GuildAnnouncement)) {
        issue(row, 'type_differs', 1); good = false;
      }
      if (spec.type !== ChannelType.GuildCategory && spec.parent && channel.parentId !== spec.parent) { issue(row, 'parent_differs', 1); good = false; }
      if (row.ready !== null) {
        const visible = channel.permissionsFor?.(guild.roles.everyone)?.has(P.ViewChannel);
        if (typeof visible !== 'boolean') { issue(row, 'snapshot_unavailable'); row.ready = null; }
        else if (!visible) { issue(row, 'private_channel', 1); good = false; }
        if (row.ready !== null && good) row.ready++;
      }
    }
  }
}
function roleProjection(row, state, roles, channels, guild, me, botId) {
  row.present = 0; row.ready = 0;
  const targets = new Set(Object.values(state.roleIds));
  if (!me || me.id !== botId || me.guild?.id !== guild.id || !Array.isArray(me._roles) ||
      me._roles.length > MAX_SNAPSHOT_ITEMS || new Set(me._roles).size !== me._roles.length ||
      me._roles.some(id => !snowflake(id) || id === guild.id) ||
      !roleCacheMatches(guild, roles, [guild.id, ...me._roles]) ||
      typeof me.roles?.highest?.comparePositionTo !== 'function' || typeof me.permissions?.has !== 'function') {
    issue(row, 'snapshot_unavailable'); row.ready = null;
  }
  const canManage = row.ready !== null ? me.permissions.has(P.ManageRoles) : false;
  if (row.ready !== null && !canManage) issue(row, 'bot_cannot_manage_roles');
  const unsafe = new Set();
  if (channels) {
    for (const channel of channels.values()) for (const [id, overwrite] of channel.permissionOverwrites.cache.entries()) {
      if (!snowflake(id) || overwrite?.id !== id || ![OverwriteType.Role, OverwriteType.Member].includes(overwrite.type) ||
          typeof overwrite.allow?.bitfield !== 'bigint' || overwrite.allow.bitfield < 0n ||
          typeof overwrite.deny?.bitfield !== 'bigint' || overwrite.deny.bitfield < 0n ||
          (targets.has(id) && overwrite.type !== OverwriteType.Role)) {
        issue(row, 'snapshot_unavailable'); row.ready = null; break;
      }
      if (targets.has(id) && (overwrite.allow.bitfield !== 0n || overwrite.deny.bitfield !== 0n)) unsafe.add(id);
    }
  } else { issue(row, 'snapshot_unavailable'); row.ready = null; }
  for (const spec of LEVEL_ROLES) {
    const id = state.roleIds[spec.level];
    if (!id) continue;
    const role = roles.get(id);
    if (!role) { issue(row, 'saved_unavailable', 1); continue; }
    row.present++;
    let good = true;
    if (!roleCacheMatches(guild, roles, [id])) { issue(row, 'snapshot_unavailable'); row.ready = null; }
    if (role.name !== spec.name) { issue(row, 'name_differs', 1); good = false; }
    if (role.managed) { issue(row, 'role_managed', 1); good = false; }
    if (role.permissions.bitfield !== 0n) { issue(row, 'role_permissions', 1); good = false; }
    if ([...roles.values()].filter(item => item.name === spec.name).length > 1) { issue(row, 'name_conflict', 1); good = false; }
    if (unsafe.has(id)) { issue(row, 'role_overwrites', 1); good = false; }
    if (row.ready !== null) {
      const position = me.roles.highest.comparePositionTo(role);
      if (!Number.isFinite(position)) { issue(row, 'snapshot_unavailable'); row.ready = null; }
      else if (position <= 0) { issue(row, 'role_hierarchy', 1); good = false; }
      if (row.ready !== null && good && canManage) row.ready++;
    }
  }
}
function emojiProjection(row, state, emojis, botId) {
  row.present = 0; row.ready = 0;
  for (const spec of manifest.emojis) {
    const saved = state.items[spec.name];
    if (!saved) continue;
    const emoji = emojis.get(saved.id);
    if (!emoji) { issue(row, 'saved_unavailable', 1); continue; }
    row.present++;
    let good = true;
    if (emoji.name !== spec.name) { issue(row, 'name_differs', 1); good = false; }
    if ([...emojis.values()].filter(item => item.name === spec.name).length > 1) { issue(row, 'name_conflict', 1); good = false; }
    if (typeof emoji.available !== 'boolean' || typeof emoji.animated !== 'boolean' || typeof emoji.managed !== 'boolean') {
      issue(row, 'snapshot_unavailable'); row.ready = null; good = false;
    } else if (!emoji.available) { issue(row, 'emoji_unavailable', 1); good = false; }
    // The SDK role-manager cache filters out uncached role IDs. The freshly
    // fetched raw restriction list must still count as restricted in that case.
    if (emoji._roles.length) { issue(row, 'emoji_restricted', 1); good = false; }
    if (emoji.animated || emoji.managed || (emoji.author && emoji.author.id !== botId)) { issue(row, 'emoji_modified', 1); good = false; }
    if (good && row.ready !== null) row.ready++;
  }
}

// Read-only diagnostic for an explicitly requested private administrator view.
// The caller owns current-user authorization and rechecks it before disclosure.
// This module never writes state, provisions resources, reads private records,
// lists guild members or returns IDs, server names, role names or raw errors.
async function inspectSetup(client, dir, context, options = {}) {
  const within = deadline(options.timeoutMs);
  const result = { state: 'unavailable', checkedAt: new Date(now(options)).toISOString(),
    layout: section(16), roles: section(7), emojis: section(25) };
  const done = () => {
    const rows = [result.layout, result.roles, result.emojis].map(finish);
    const unavailable = rows.filter(row => row.state === 'unavailable').length;
    result.state = unavailable === rows.length ? 'unavailable' : unavailable ? 'partial' : 'complete';
    result.checkedAt = new Date(now(options)).toISOString();
    return result;
  };
  const guild = context?.guild; const botId = context?.botId;
  if (typeof dir !== 'string' || !path.isAbsolute(dir) || !snowflake(guild?.id) || !snowflake(botId) ||
      client?.user?.id !== botId || client.guilds?.cache?.get(guild.id) !== guild || guild.available === false) {
    for (const row of [result.layout, result.roles, result.emojis]) issue(row, 'binding_mismatch');
    return done();
  }
  const layout = await savedState(dir, 'server-layout.json', result.layout, validateLayoutState, guild.id, within);
  if (!layout) {
    issue(result.roles, 'binding_unavailable'); issue(result.emojis, 'binding_unavailable');
    return done();
  }
  const [roleState, emojiState] = await Promise.all([
    savedState(dir, 'level-roles.json', result.roles, validateLevelRoleState, guild.id, within),
    savedState(dir, 'emoji-import.json', result.emojis, value => { validateManifest(manifest); validateEmojiImportState(value, manifest); }, guild.id, within),
  ]);
  result.layout.saved = Object.keys(layout.categoryIds).length + Object.keys(layout.channelIds).length;
  if (roleState) result.roles.saved = Object.keys(roleState.roleIds).length;
  if (emojiState) result.emojis.saved = Object.keys(emojiState.items).length;
  for (const row of [result.layout, result.roles, result.emojis]) if (row.saved !== null && row.saved < row.expected) issue(row, 'setup_incomplete');
  let roles; let me; let channels; let emojis;
  const wantRoles = result.layout.saved > 0 || result.roles.saved > 0;
  if (wantRoles) {
    try { roles = collection(await within(() => guild.roles.fetch()), guild.id, 'roles'); }
    catch (error) {
      if (result.layout.saved > 0) issue(result.layout, readCode(error));
      if (result.roles.saved > 0) issue(result.roles, readCode(error));
    }
  }
  if (roles && result.roles.saved > 0) {
    try { me = await within(() => guild.members.fetchMe({ force: true })); }
    catch (error) { issue(result.roles, readCode(error)); }
  }
  if (wantRoles) {
    try { channels = collection(await within(() => guild.channels.fetch()), guild.id, 'channels'); }
    catch (error) {
      if (result.layout.saved > 0) issue(result.layout, readCode(error));
      if (result.roles.saved > 0) issue(result.roles, readCode(error));
    }
  }
  if (result.emojis.saved > 0) {
    try { emojis = collection(await within(() => guild.emojis.fetch()), guild.id, 'emojis'); }
    catch (error) { issue(result.emojis, readCode(error)); }
  }
  if (!result.layout.saved) result.layout.present = result.layout.ready = 0;
  else if (channels) {
    try { layoutProjection(result.layout, layout, channels, guild, roles); }
    catch { issue(result.layout, 'snapshot_unavailable'); result.layout.ready = null; }
  }
  if (roleState) {
    if (!result.roles.saved) result.roles.present = result.roles.ready = 0;
    else if (roles) {
      try { roleProjection(result.roles, roleState, roles, channels, guild, me, botId); }
      catch { issue(result.roles, 'snapshot_unavailable'); result.roles.ready = null; }
    }
  }
  if (emojiState) {
    if (!result.emojis.saved) result.emojis.present = result.emojis.ready = 0;
    else if (emojis) {
      try { emojiProjection(result.emojis, emojiState, emojis, botId); }
      catch { issue(result.emojis, 'snapshot_unavailable'); result.emojis.ready = null; }
    }
  }
  return done();
}

module.exports = { inspectSetup, SETUP_TIMEOUT_MS, SETUP_ISSUE_TEXT };

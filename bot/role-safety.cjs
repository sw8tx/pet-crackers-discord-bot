'use strict';

const { OverwriteType, PermissionFlagsBits: P } = require('discord.js');
const { problem, snowflake } = require('./community-core.cjs');

// Zero guild permissions do not make a role harmless: a channel overwrite can
// grant private access, and removing a role with a deny can bypass a restriction.
// Fetch the complete non-thread channel list each time; threads inherit their
// parent permissions. Never infer safety from the gateway channel cache.
async function assertRoleChannelSafety(guild, roleIds, sourceIds) {
  if (!snowflake(guild?.id) || !Array.isArray(roleIds) || !roleIds.length ||
      roleIds.some(id => !snowflake(id) || id === guild.id) || new Set(roleIds).size !== roleIds.length ||
      !Array.isArray(sourceIds) || !sourceIds.length || sourceIds.some(id => !snowflake(id)) ||
      typeof guild.channels?.fetch !== 'function') throw problem('ROLE_STATE_UNCERTAIN');
  const targets = new Set(roleIds);
  const channels = await guild.channels.fetch();
  if (!channels || typeof channels.entries !== 'function' || typeof channels.has !== 'function' ||
      sourceIds.some(id => !channels.has(id))) throw problem('ROLE_STATE_UNCERTAIN');
  for (const [channelId, channel] of channels.entries()) {
    const overwrites = channel?.permissionOverwrites?.cache;
    if (!snowflake(channelId) || channel?.id !== channelId || channel.guildId !== guild.id ||
        !overwrites || typeof overwrites.entries !== 'function') throw problem('ROLE_STATE_UNCERTAIN');
    for (const [id, overwrite] of overwrites.entries()) {
      if (!snowflake(id) || overwrite?.id !== id ||
          ![OverwriteType.Role, OverwriteType.Member].includes(overwrite.type) ||
          typeof overwrite.allow?.bitfield !== 'bigint' || overwrite.allow.bitfield < 0n ||
          typeof overwrite.deny?.bitfield !== 'bigint' || overwrite.deny.bitfield < 0n) throw problem('ROLE_STATE_UNCERTAIN');
      if (!targets.has(id)) continue;
      if (overwrite.type !== OverwriteType.Role) throw problem('ROLE_STATE_UNCERTAIN');
      if (overwrite.allow.bitfield !== 0n || overwrite.deny.bitfield !== 0n) throw problem('ROLE_ACCESS_CONFLICT');
    }
  }
  return channels;
}

// Every singular role PUT/DELETE gets a new check, including the later
// mutations of one batch. Never reuse role permissions or hierarchy from a
// lookup which happened before a member fetch, another role write or a retry.
async function assertRoleMutationSafety(guild, { botId, roles: bindings, sourceIds } = {}) {
  if (!snowflake(guild?.id) || !snowflake(botId) || !Array.isArray(bindings) || !bindings.length ||
      bindings.some(binding => !binding || !snowflake(binding.id) || binding.id === guild.id ||
        typeof binding.name !== 'string' || binding.name.length < 1 || binding.name.length > 100) ||
      new Set(bindings.map(binding => binding.id)).size !== bindings.length ||
      new Set(bindings.map(binding => binding.name)).size !== bindings.length ||
      typeof guild.roles?.fetch !== 'function' || typeof guild.members?.fetchMe !== 'function') throw problem('ROLE_STATE_UNCERTAIN');
  // SDK member permissions and hierarchy read the guild's role cache. Refresh
  // role definitions first, then the bot's current role membership.
  const roles = await guild.roles.fetch();
  if (!roles || typeof roles.entries !== 'function' || typeof roles.has !== 'function' || !roles.has(guild.id)) throw problem('ROLE_STATE_UNCERTAIN');
  for (const [id, role] of roles.entries()) {
    if (!snowflake(id) || role?.id !== id || typeof role.name !== 'string' ||
        (role.guild?.id !== undefined && role.guild.id !== guild.id)) throw problem('ROLE_STATE_UNCERTAIN');
  }
  const me = await guild.members.fetchMe({ force: true });
  const channels = await assertRoleChannelSafety(guild, bindings.map(binding => binding.id), sourceIds);
  // No awaited work follows these checks. A role update, new conflicting name,
  // membership change or removal observed during the channel read must affect
  // the decision immediately before the caller's singular PUT/DELETE.
  if (me?.id !== botId || !me.permissions?.has(P.ManageRoles)) throw problem('MISSING_PERMISSIONS');
  if (typeof me.roles?.highest?.comparePositionTo !== 'function') throw problem('ROLE_HIERARCHY');
  const cached = guild.roles.cache;
  if (!cached || typeof cached.get !== 'function' || typeof cached.values !== 'function') throw problem('ROLE_STATE_UNCERTAIN');
  for (const binding of bindings) {
    const role = roles.get(binding.id);
    const current = cached.get(binding.id);
    if (!role || !current) throw problem('SAVED_ROLE_UNAVAILABLE');
    const names = [...roles.values()].filter(candidate => candidate.name === binding.name);
    const currentNames = [...cached.values()].filter(candidate => candidate?.name === binding.name);
    if (names.length !== 1 || names[0].id !== binding.id || role.name !== binding.name ||
        role.managed !== false || role.permissions?.bitfield !== 0n || current.id !== binding.id ||
        currentNames.length !== 1 || currentNames[0].id !== binding.id || current.name !== binding.name ||
        current.managed !== false || current.permissions?.bitfield !== 0n ||
        (current.guild?.id !== undefined && current.guild.id !== guild.id)) throw problem('ROLE_NAME_CONFLICT');
    if (me.roles.highest.comparePositionTo(current) <= 0) throw problem('ROLE_HIERARCHY');
  }
  // A caller with a private source can validate that exact category/channel
  // from these same fresh reads synchronously, without a new network window
  // between the final permission checks and its singular role write.
  return { channels, me };
}

module.exports = { assertRoleChannelSafety, assertRoleMutationSafety };

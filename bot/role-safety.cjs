'use strict';

const { ChannelType, OverwriteType, PermissionFlagsBits: P } = require('discord.js');
const { problem, snowflake } = require('./community-core.cjs');

// Zero guild permissions do not make a role harmless: a channel overwrite can
// grant private access, and removing a role with a deny can bypass a restriction.
// Fetch the complete non-thread channel list each time; threads inherit their
// parent permissions. Never infer safety from the gateway channel cache.
function assertRoleChannelSnapshot(guild, roleIds, sourceIds, channels) {
  if (!snowflake(guild?.id) || !Array.isArray(roleIds) || !roleIds.length ||
      roleIds.some(id => !snowflake(id) || id === guild.id) || new Set(roleIds).size !== roleIds.length ||
      !Array.isArray(sourceIds) || !sourceIds.length || sourceIds.some(id => !snowflake(id)) ||
      typeof guild.channels?.fetch !== 'function') throw problem('ROLE_STATE_UNCERTAIN');
  const targets = new Set(roleIds);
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
async function assertRoleChannelSafety(guild, roleIds, sourceIds) {
  if (typeof guild?.channels?.fetch !== 'function') throw problem('ROLE_STATE_UNCERTAIN');
  return assertRoleChannelSnapshot(guild, roleIds, sourceIds, await guild.channels.fetch());
}

const THREAD_TYPES = new Set([ChannelType.PublicThread, ChannelType.PrivateThread, ChannelType.AnnouncementThread]);
function channelCacheEvidence(guild, roleIds) {
  const cache = guild.channels?.cache;
  if (!cache || typeof cache.entries !== 'function') throw problem('ROLE_STATE_UNCERTAIN');
  const rows = new Map();
  for (const [id, channel] of cache.entries()) {
    if (THREAD_TYPES.has(channel?.type)) continue;
    const overwrites = roleIds.map(roleId => {
      const overwrite = channel?.permissionOverwrites?.cache?.get?.(roleId);
      return overwrite ? [roleId, overwrite.id, overwrite.type,
        String(overwrite.allow?.bitfield), String(overwrite.deny?.bitfield)] : [roleId];
    });
    rows.set(id, { channel, signature: JSON.stringify([channel?.id, channel?.guildId,
      channel?.type, channel?.parentId, overwrites]) });
  }
  return { cache, rows };
}
function assertUnchangedChannelCache(guild, roleIds, previous) {
  const current = channelCacheEvidence(guild, roleIds);
  if (current.cache !== previous.cache || current.rows.size !== previous.rows.size) throw problem('ROLE_STATE_UNCERTAIN');
  for (const [id, item] of current.rows) {
    const before = previous.rows.get(id);
    if (!before || item.channel !== before.channel || item.signature !== before.signature) throw problem('ROLE_STATE_UNCERTAIN');
  }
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
  if (typeof guild.channels?.fetch !== 'function') throw problem('ROLE_STATE_UNCERTAIN');
  const channels = await guild.channels.fetch();
  // No awaited work follows these checks. A role update, new conflicting name,
  // membership change or removal observed during the channel read must affect
  // the decision immediately before the caller's singular PUT/DELETE.
  const roleIds = bindings.map(binding => binding.id);
  let observedCache = null;
  const assertCurrent = () => {
    assertRoleChannelSnapshot(guild, roleIds, sourceIds, channels);
    // The full REST collection is the safety evidence. The gateway cache is
    // only an invalidation signal: new/replaced channels or later overwrites
    // must not disappear behind an older collection while an intent is saved.
    if (observedCache) assertUnchangedChannelCache(guild, roleIds, observedCache);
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
    if (!observedCache) {
      const current = channelCacheEvidence(guild, roleIds);
      // A ChannelCreate can arrive while the final REST response is in flight.
      // Its known overwrite must invalidate the response even before this
      // guard is returned. Cache safety alone still never authorizes a write.
      assertRoleChannelSnapshot(guild, roleIds, sourceIds,
        new Map([...current.rows].map(([id, evidence]) => [id, evidence.channel])));
      observedCache = current;
    }
  };
  assertCurrent();
  // A caller with a private source can validate that exact category/channel
  // from these same fresh reads synchronously, without a new network window
  // between the final permission checks and its singular role write.
  return { channels, me, assertCurrent };
}

module.exports = { assertRoleChannelSafety, assertRoleMutationSafety };

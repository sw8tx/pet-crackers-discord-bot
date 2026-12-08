'use strict';

const { PermissionFlagsBits: P } = require('discord.js');
const { snowflake } = require('./community-core.cjs');

class AuthorityError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const uncertain = () => new AuthorityError('ADMIN_STATE_UNCERTAIN');
const required = () => new AuthorityError('ADMIN_REQUIRED');

function roleEvidence(collection) {
  if (collection === undefined) return null;
  if (typeof collection?.entries !== 'function') throw uncertain();
  return { collection, rows: new Map([...collection].map(([id, role]) => [id, {
    id: role?.id, guildId: role?.guild?.id, permissions: role?.permissions?.bitfield,
  }])) };
}
function sameRoleDefinitions(current, previous) {
  if (!current || !previous) return current === previous;
  if (current.rows.size !== previous.rows.size) return false;
  for (const [id, row] of current.rows) {
    const before = previous.rows.get(id);
    // Get Guild replaces SDK role objects even for an unchanged response. Only
    // changed authority fields/IDs invalidate another in-flight safe check.
    if (!before || row.id !== before.id || row.guildId !== before.guildId || row.permissions !== before.permissions) return false;
  }
  return true;
}
function sameRoleEvidence(current, previous) {
  return sameRoleDefinitions(current, previous) && (!current || current.collection === previous.collection);
}
function memberEvidence(member) {
  if (!member) return null;
  // cache:false clones a cached SDK member. Its role IDs will not follow later
  // updates to that cached member, even though its permission getter is live.
  const rawRoles = member._roles === undefined ? null : [...member._roles].sort();
  const roleIds = member.roles?.cache?.keys ? [...member.roles.cache.keys()].sort() : null;
  return { member, signature: JSON.stringify([member.id, member.guild?.id, member.user?.id, member.user?.bot,
    String(member.permissions?.bitfield), rawRoles, roleIds]) };
}
function sameMemberEvidence(current, previous) {
  return current === null || previous === null ? current === previous
    : current.member === previous.member && current.signature === previous.signature;
}

// Invoke after the interaction ACK and immediately before the protected action.
// A queued interaction's original memberPermissions is not current authority.
// This performs only three bounded-scope reads, never a full member-list read.
async function assertCurrentAdministrator(guild, userId) {
  try {
    if (!snowflake(guild?.id) || !snowflake(userId) || typeof guild.fetch !== 'function' ||
        typeof guild.roles?.fetch !== 'function' || typeof guild.members?.fetch !== 'function') throw uncertain();
    const currentGuild = await guild.fetch();
    if (currentGuild?.id !== guild.id || !snowflake(currentGuild.ownerId)) throw uncertain();
    const ownerId = currentGuild.ownerId;
    const observedOwnerId = guild.ownerId;
    const observedGuild = guild.client?.guilds?.cache?.get(guild.id);
    const roles = await guild.roles.fetch();
    if (!roles || typeof roles.entries !== 'function' || !roles.has?.(guild.id) ||
        !Number.isSafeInteger(roles.size) || roles.size < 1 || roles.size > 1000) throw uncertain();
    for (const [id, role] of roles) {
      if (!snowflake(id) || role?.id !== id || role.guild?.id !== guild.id ||
          typeof role.permissions?.bitfield !== 'bigint' || role.permissions.bitfield < 0n) throw uncertain();
    }
    const fetchedRoles = roleEvidence(roles);
    const cachedRoles = roleEvidence(guild.roles.cache);
    // The SDK's complete role fetch adds/updates roles but does not remove
    // cached definitions absent from that response. Its member permission
    // getter must not authorize through such a stale Administrator role.
    if (cachedRoles && !sameRoleDefinitions(cachedRoles, fetchedRoles)) throw uncertain();
    const memberCache = guild.members.cache;
    const cachedMember = memberEvidence(memberCache?.get?.(userId));
    const member = await guild.members.fetch({ user: userId, force: true, cache: false });
    if (member?.id !== userId || member.guild?.id !== guild.id || member.user?.id !== userId ||
        typeof member.user.bot !== 'boolean' || typeof member.permissions?.bitfield !== 'bigint' ||
        member.permissions.bitfield < 0n || typeof member.permissions?.has !== 'function') throw uncertain();
    if (member.user.bot) throw required();
    const owner = ownerId === userId;
    const administrator = member.permissions.has(P.Administrator);
    if (typeof administrator !== 'boolean') throw uncertain();
    if (!owner && !administrator) throw required();
    const fetchedMember = memberEvidence(member);
    const assertCurrent = () => {
      try {
        if (member?.id !== userId || member.guild?.id !== guild.id || member.user?.id !== userId ||
            typeof member.user.bot !== 'boolean' || typeof member.permissions?.has !== 'function') throw uncertain();
        if (member.user.bot || (!owner && !member.permissions.has(P.Administrator))) throw required();
        if (currentGuild.id !== guild.id || currentGuild.ownerId !== ownerId || guild.ownerId !== observedOwnerId ||
            guild.available === false || guild.client?.guilds?.cache?.get(guild.id) !== observedGuild ||
            !sameRoleEvidence(roleEvidence(roles), fetchedRoles) || !sameRoleEvidence(roleEvidence(guild.roles.cache), cachedRoles) ||
            guild.members.cache !== memberCache || !sameMemberEvidence(memberEvidence(memberCache?.get?.(userId)), cachedMember) ||
            !sameMemberEvidence(memberEvidence(member), fetchedMember)) throw uncertain();
      } catch (error) {
        if (error instanceof AuthorityError) throw error;
        throw uncertain();
      }
    };
    // Authoritative reads establish permission. Later cache changes can only
    // invalidate this prepared result, never grant new authority. Callers may
    // run this after other bounded reads/local writes, with no REST loop.
    assertCurrent();
    const result = { userId, guildId: guild.id, owner };
    Object.defineProperty(result, 'assertCurrent', { value: assertCurrent });
    return Object.freeze(result);
  } catch (error) {
    if (error instanceof AuthorityError) throw error;
    if (Number(error?.code) === 10007 && (error.status === undefined || error.status === 404)) throw required();
    throw uncertain();
  }
}

module.exports = { assertCurrentAdministrator };

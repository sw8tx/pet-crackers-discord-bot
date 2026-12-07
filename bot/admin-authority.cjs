'use strict';

const { PermissionFlagsBits: P } = require('discord.js');
const { snowflake } = require('./community-core.cjs');

class AuthorityError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const uncertain = () => new AuthorityError('ADMIN_STATE_UNCERTAIN');
const required = () => new AuthorityError('ADMIN_REQUIRED');

// Invoke after the interaction ACK and immediately before the protected action.
// A queued interaction's original memberPermissions is not current authority.
// This performs only three bounded-scope reads, never a full member-list read.
async function assertCurrentAdministrator(guild, userId) {
  try {
    if (!snowflake(guild?.id) || !snowflake(userId) || typeof guild.fetch !== 'function' ||
        typeof guild.roles?.fetch !== 'function' || typeof guild.members?.fetch !== 'function') throw uncertain();
    const currentGuild = await guild.fetch();
    if (currentGuild?.id !== guild.id || !snowflake(currentGuild.ownerId)) throw uncertain();
    const roles = await guild.roles.fetch();
    if (!roles || typeof roles.entries !== 'function' || !roles.has?.(guild.id) ||
        !Number.isSafeInteger(roles.size) || roles.size < 1 || roles.size > 1000) throw uncertain();
    for (const [id, role] of roles) {
      if (!snowflake(id) || role?.id !== id || role.guild?.id !== guild.id ||
          typeof role.permissions?.bitfield !== 'bigint' || role.permissions.bitfield < 0n) throw uncertain();
    }
    const member = await guild.members.fetch({ user: userId, force: true, cache: false });
    if (member?.id !== userId || member.guild?.id !== guild.id || member.user?.id !== userId ||
        typeof member.user.bot !== 'boolean' || typeof member.permissions?.bitfield !== 'bigint' ||
        member.permissions.bitfield < 0n || typeof member.permissions?.has !== 'function') throw uncertain();
    if (member.user.bot) throw required();
    const owner = currentGuild.ownerId === userId;
    const administrator = member.permissions.has(P.Administrator);
    if (typeof administrator !== 'boolean') throw uncertain();
    if (!owner && !administrator) throw required();
    return Object.freeze({ userId, guildId: guild.id, owner });
  } catch (error) {
    if (error instanceof AuthorityError) throw error;
    if (Number(error?.code) === 10007 && (error.status === undefined || error.status === 404)) throw required();
    throw uncertain();
  }
}

module.exports = { assertCurrentAdministrator };

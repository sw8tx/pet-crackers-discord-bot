'use strict';

const { MessageFlags } = require('discord.js');

const SNOWFLAKE = /^[0-9]{17,20}$/;
const PREFIXES = Object.freeze([
  'pc:panel:', 'pc:bugs:', 'pc:apply:', 'pc:suggest:', 'pc:member:',
  'pc:stats:', 'pc:giveaway:', 'pc:guard:', 'pc:support:', 'pc:codes:', 'pc:health:',
]);
const COMMANDS = new Set(['rank', 'leaderboard', 'server-status']);
const NOTICE = 'Pet Crackers is connected. Community features are temporarily paused while the existing server data is being transferred. Your request was not processed. Please try again after the transfer is complete.';
const MAX_SEEN = 2048;
const validId = value => typeof value === 'string' && SNOWFLAKE.test(value);

// This module has no feature-state, filesystem or provisioning dependencies.
// Even old submitted modals receive only this static private acknowledgement;
// no submitted fields, uploads, private records or permission claims are read.
function createMigrationHandler(client) {
  const seen = new Set();
  return async function handleMigrationInteraction(interaction) {
    const botId = client.user?.id;
    const applicationId = client.application?.id || botId;
    if (!validId(botId) || !validId(applicationId) || !validId(interaction?.id) ||
        !validId(interaction?.guildId) || interaction.user?.bot === true ||
        interaction.applicationId !== applicationId) return false;

    const command = interaction.isChatInputCommand?.() === true && COMMANDS.has(interaction.commandName);
    const component = interaction.isMessageComponent?.() === true;
    const modal = interaction.isModalSubmit?.() === true;
    const customId = interaction.customId;
    const control = (component || modal) && typeof customId === 'string' && customId.length <= 100 &&
      PREFIXES.some(prefix => customId.startsWith(prefix));
    if (!command && !control) return false;
    if ((component || (modal && interaction.message)) && (interaction.message?.author?.id !== botId ||
        (interaction.message.applicationId && interaction.message.applicationId !== applicationId))) return false;
    if (interaction.replied || interaction.deferred || seen.has(interaction.id)) return true;
    if (typeof interaction.reply !== 'function') return false;

    // Reserve before awaiting Discord. A lost acknowledgement must not cause
    // another POST for the same event. Keep only bounded in-memory metadata.
    if (seen.size >= MAX_SEEN) seen.delete(seen.values().next().value);
    seen.add(interaction.id);
    await interaction.reply({
      content: NOTICE,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
    return true;
  };
}

module.exports = { createMigrationHandler };

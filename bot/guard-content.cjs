'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, SeparatorBuilder, TextDisplayBuilder } = require('discord.js');
const { icon, emoji, brandedPanelHeader } = require('./community-theme.cjs');

const GUARD_VERSION = 'pet-crackers-guard-1';
const GUARD_IDS = Object.freeze({ about: 'pc:guard:about', dismiss: 'pc:guard:dismiss:', timeout: 'pc:guard:timeout:', clear: 'pc:guard:clear:' });
const text = content => new TextDisplayBuilder().setContent(content);
const separator = () => new SeparatorBuilder().setDivider(true);
function button(id, label, style, symbol, disabled = false) {
  return new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setEmoji(symbol).setDisabled(disabled);
}
function message(components, ephemeral = false) {
  return { flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
    components: components.map(component => component.toJSON()), allowedMentions: { parse: [], repliedUser: false } };
}
function caseIds(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) throw new TypeError('Invalid guard case.');
  return [GUARD_IDS.dismiss + id, GUARD_IDS.timeout + id, GUARD_IDS.clear + id];
}
function buildGuardPanel({ generalId, emojiIds = {} } = {}) {
  const channel = /^[0-9]{16,22}$/.test(generalId || '') ? `<#${generalId}>` : '**#general**';
  return message([
    ...brandedPanelHeader(`## ${icon(emojiIds, 'pc_shield', '🛡️')} Server Safety · Do Not Interact`,
      '**Please do not post in this channel.**\nThis clearly marked honeypot helps the team spot unwanted automated activity.', 'server-safety'),
    text(`🐾 **Looking for the community?**\nHead to ${channel} to chat. You do not need to type here to join, verify or receive rewards.\n\n`
      + '🔎 **What happens here?**\nPosting here triggers a DM and a temporary server ban for 10 minutes. The security log records the action and expiry. Message text and attachments are not copied.'),
    separator(),
    new ActionRowBuilder().addComponents(button(GUARD_IDS.about, 'How Safety Works', ButtonStyle.Secondary, emoji(emojiIds, 'pc_shield', '🛡️'))),
    text('-# The temporary ban prevents rejoining for 10 minutes. Administrators and bots are exempt; automated release requires the bot to be online and have Ban Members permission.'),
  ]);
}
function buildGuardHelp({ emojiIds = {} } = {}) {
  return message([
    text(`## ${icon(emojiIds, 'pc_shield', '🛡️')} A Calm, Safer Community`),
    text('This is a security test channel, not a verification step. Please use the regular community channels.\n\n'
      + 'Posting here triggers a private warning DM and a 10-minute temporary server ban. The security log records delivery and moderation status. '
      + 'When the restriction expires, you may rejoin using a valid invite. If DMs are blocked, removal can still proceed.\n\n'
      + 'Never share account passwords, bot tokens or recovery codes. Use the existing support channels if you need help.'),
  ], true);
}
function buildGuardCase(record, { emojiIds = {} } = {}) {
  caseIds(record.nonce);
  const names = { review: '🕓 Needs review', dismissed: '✅ Dismissed', timed_out: '⏳ Timed out',
    cleared: '🔓 Timeout no longer active', expired: '🌙 Timeout window ended', unconfirmed: '⚠️ Outcome unconfirmed' };
  const url = `https://discord.com/channels/${record.guildId}/${record.trapId}/${record.firstMessageId}`;
  const pending = !!record.action;
  const components = [
    text(`## ${icon(emojiIds, 'pc_shield', '🛡️')} Honeypot Review`),
    text(`**Account:** <@${record.userId}>\n**Status:** ${pending ? '⏳ Checking a moderation action' : names[record.stage]}\n`
      + `**Detected:** <t:${Math.floor(record.createdAt / 1000)}:f>\n**Posts in this case:** ${record.count}\n[View first post](${url})`),
    separator(),
    text('Review the context before taking action. A mistaken click or post is possible; this signal alone does not establish abuse.'),
  ];
  if (record.timeoutUntil) components.push(text(`**Recorded timeout end:** <t:${Math.floor(record.timeoutUntil / 1000)}:f>`));
  if (record.stage === 'unconfirmed' && record.requestUntil) components.push(text(`**Requested timeout end:** <t:${Math.floor(record.requestUntil / 1000)}:f>`));
  if (record.lastActorId) components.push(text(`**Last reviewer:** <@${record.lastActorId}>`));
  if (record.notice) components.push(text({
    existing_timeout: 'Another timeout is active. This case will not replace or clear it.',
    uncertain: 'The result is uncertain. The bot is checking the fixed expiry and will not repeat or extend the timeout.',
    rejected: 'Discord rejected the action. Review the current permissions and try again if appropriate.',
    reviewer_changed: 'The reviewer no longer had administrator access before this action started. Nothing was changed; an administrator can review the case again.',
    request_expired: 'The timeout request expired before it could start. No timeout was sent. An administrator can review the case again.',
    uncertain_expired: 'The request’s time window has ended. Discord never confirmed whether the timeout was applied. It will not be sent again for this case.',
    clear_expired: 'The original timeout window ended before the clear request could start. No clear request was sent.',
    clear_unconfirmed: 'The original timeout window has ended. The earlier clear request’s result was not confirmed, and it will not be sent again.',
    already_cleared: 'This case’s timeout was already inactive when checked. No clear request was needed or sent.',
  }[record.notice]));
  components.push(separator(), new ActionRowBuilder().addComponents(
    button(GUARD_IDS.dismiss + record.nonce, 'Dismiss', ButtonStyle.Secondary, emoji(emojiIds, 'pc_check', '✅'), pending || record.stage !== 'review'),
    button(GUARD_IDS.timeout + record.nonce, 'Timeout 10 min', ButtonStyle.Danger, emoji(emojiIds, 'pc_alert', '⏳'), pending || record.stage !== 'review' || record.timeoutAttempted),
    button(GUARD_IDS.clear + record.nonce, 'Clear Timeout', ButtonStyle.Secondary, emoji(emojiIds, 'pc_key', '🔓'), pending || record.stage !== 'timed_out'),
  ), text('-# Administrator review only · Metadata only · No automatic punishment'));
  return message(components);
}
function buildGuardStatus(value) { return message([text(value)], true); }

module.exports = { GUARD_VERSION, GUARD_IDS, caseIds, buildGuardPanel, buildGuardHelp, buildGuardCase, buildGuardStatus };

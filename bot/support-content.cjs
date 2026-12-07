'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, MessageFlags, ModalBuilder,
  SeparatorBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const { icon, emoji, brandedHeader } = require('./community-theme.cjs');

const SUPPORT_VERSION = 'pet-crackers-support-1';
const SUPPORT_IDS = Object.freeze({ select: 'pc:support:area', mine: 'pc:support:mine', help: 'pc:support:help',
  submit: 'pc:support:submit:', claim: 'pc:support:claim:', release: 'pc:support:release:', close: 'pc:support:close:', reopen: 'pc:support:reopen:' });
const SUPPORT_AREAS = Object.freeze({
  general: { label: 'General Help', emoji: '💬', icon: 'pc_chat', description: 'Questions about the community or game.' },
  player_report: { label: 'Player Report', emoji: '🛡️', icon: 'pc_shield', description: 'Report a player or a community concern privately.' },
  appeal: { label: 'Appeal', emoji: '📜', icon: 'pc_scroll', description: 'Ask the team to review a moderation decision.' },
  partnership: { label: 'Partnership', emoji: '🤝', icon: 'pc_heart', description: 'Discuss a collaboration or community partnership.' },
});
const SUPPORT_LIMITS = Object.freeze({ subject: 100, details: 1500, username: 20 });
const text = value => new TextDisplayBuilder().setContent(value);
const separator = () => new SeparatorBuilder().setDivider(true);
function safeText(value, max) {
  const source = String(value || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '').trim();
  let output = '';
  for (const point of source) {
    const escaped = /[\\`*_{}\[\]()#+.!|>~-]/.test(point) ? '\\' + point : /[@<]/.test(point) ? point + '\u200B' : point;
    if (output.length + escaped.length > max) return output + '…';
    output += escaped;
  }
  return output || 'Not provided.';
}
function message(components, ephemeral = false) {
  const serialized = components.map(component => component.toJSON());
  if (serialized.reduce((sum, component) => sum + (component.content?.length || 0), 0) > 4000) throw new RangeError('Support message text is too long.');
  return { flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0), components: serialized,
    allowedMentions: { parse: [], repliedUser: false } };
}
function button(id, label, style, value, disabled = false) {
  return new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setEmoji(value).setDisabled(disabled);
}
function ticketIds(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) throw new TypeError('Invalid support ticket.');
  return [SUPPORT_IDS.claim, SUPPORT_IDS.release, SUPPORT_IDS.close, SUPPORT_IDS.reopen].map(prefix => prefix + id);
}
function buildSupportPanel({ emojiIds = {} } = {}) {
  const menu = new StringSelectMenuBuilder().setCustomId(SUPPORT_IDS.select).setPlaceholder('Choose a support area').setMinValues(1).setMaxValues(1)
    .addOptions(Object.entries(SUPPORT_AREAS).map(([key, area]) => new StringSelectMenuOptionBuilder()
      .setLabel(area.label).setDescription(area.description).setValue(key).setEmoji(emoji(emojiIds, area.icon, area.emoji))));
  return message([
    brandedHeader(`## ${icon(emojiIds, 'pc_ticket', '🎟️')} Pet Crackers Support Desk`,
      'Need a hand? Choose an area below and tell us what you need. Your form opens a **private support channel** with the team.', 'pc_ticket'),
    text('💬 **General Help** · Questions and guidance\n🛡️ **Player Report** · A private report about a player\n📜 **Appeal** · Request a review\n🤝 **Partnership** · Collaborations and community projects'),
    separator(), new ActionRowBuilder().addComponents(menu),
    new ActionRowBuilder().addComponents(
      button(SUPPORT_IDS.mine, 'My Ticket', ButtonStyle.Primary, emoji(emojiIds, 'pc_mail', '📂')),
      button(SUPPORT_IDS.help, 'Helpful Info', ButtonStyle.Secondary, emoji(emojiIds, 'pc_book', '📖')),
    ),
    text('-# One active support ticket per person. Add screenshots or files inside your private channel after it opens. Never share passwords, bot tokens or recovery codes.'),
  ]);
}
function buildSupportModal({ nonce, kind }) {
  ticketIds(nonce);
  if (!SUPPORT_AREAS[kind]) throw new TypeError('Unknown support area.');
  const input = (id, label, description, required, style) => new LabelBuilder().setLabel(label).setDescription(description).setTextInputComponent(
    new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(required).setMaxLength(SUPPORT_LIMITS[id]),
  );
  return new ModalBuilder().setCustomId(SUPPORT_IDS.submit + nonce).setTitle('Support · ' + SUPPORT_AREAS[kind].label).addLabelComponents(
    input('subject', 'What do you need help with?', 'Give your request a short, clear title.', true, TextInputStyle.Short),
    input('details', 'Details', 'Explain what happened and what help you need. Attach evidence in the private channel afterwards.', true, TextInputStyle.Paragraph),
    input('username', 'Roblox username (optional)', 'Your account username only. Do not enter a password.', false, TextInputStyle.Short),
  );
}
function buildSupportTicket(record, { emojiIds = {} } = {}) {
  ticketIds(record.nonce);
  const open = record.status === 'open';
  const closed = record.status === 'closed';
  const status = ({ preparing: 'Preparing', open: 'Open', closing: 'Closing', closed: 'Closed', reopening: 'Reopening' })[record.status];
  const area = SUPPORT_AREAS[record.kind];
  if (!area || !status) throw new TypeError('Invalid support ticket.');
  return message([
    text(`## ${icon(emojiIds, 'pc_ticket', '🎟️')} ${area.label}`),
    text(`**Opened by:** <@${record.userId}> · <t:${Math.floor(record.createdAt / 1000)}:f>\n**Status:** ${status}\n**Assigned to:** ${record.assigneeId ? '<@' + record.assigneeId + '>' : 'Waiting for a team member'}`),
    separator(), text('### ' + safeText(record.subject, 200)), text(safeText(record.details, 3000)),
    text('**Roblox username:** ' + safeText(record.username, 40)),
    separator(), new ActionRowBuilder().addComponents(
      button(SUPPORT_IDS.claim + record.nonce, 'Claim', ButtonStyle.Success, emoji(emojiIds, 'pc_check', '✅'), !open || !!record.assigneeId),
      button(SUPPORT_IDS.release + record.nonce, 'Release', ButtonStyle.Secondary, emoji(emojiIds, 'pc_refresh', '↩️'), !open || !record.assigneeId),
      button(SUPPORT_IDS.close + record.nonce, 'Close Ticket', ButtonStyle.Danger, emoji(emojiIds, 'pc_lock', '🔒'), !open),
      button(SUPPORT_IDS.reopen + record.nonce, 'Reopen', ButtonStyle.Secondary, emoji(emojiIds, 'pc_key', '🔓'), !closed),
    ),
    text(closed ? '-# Archived and read-only. You or an administrator can reopen this same channel when you have no other active support ticket.'
      : '-# Add screenshots or files directly in this private channel. Only administrators can claim it; you or an administrator can close it.'),
  ]);
}
function buildSupportHelp({ channels = {}, emojiIds = {} } = {}) {
  const bugChannel = /^[0-9]{16,22}$/.test(channels['bug-reports'] || '') ? `<#${channels['bug-reports']}>` : '**#bug-reports**';
  return message([
    text(`## ${icon(emojiIds, 'pc_book', '📖')} Helpful Support Info`),
    text('📝 **Explain the issue clearly.** Tell us what happened, when it happened and what result you are hoping for.\n\n'
      + '📎 **Add evidence after opening.** Upload screenshots or files directly in your private ticket. Avoid personal information and account credentials.\n\n'
      + `🐛 **Found a game bug?** Use ${bugChannel} for the dedicated bug-report form.\n\n`
      + '🎬 **Applying as a Tester or Creator?** Use the separate application panel in this support channel.\n\n'
      + '🕓 **Keep the conversation together.** One support ticket can be active at a time. Closed tickets keep their messages and files and may be reopened.'),
    text('-# Tickets are visible to you, the bot and server administrators. Appeals and partnerships are reviewed individually; submission does not guarantee approval.'),
  ], true);
}
function buildSupportStatus(value, channelId) {
  return message([text(value + (/^[0-9]{16,22}$/.test(channelId || '') ? '\n\n<#' + channelId + '>' : ''))], true);
}

module.exports = { SUPPORT_VERSION, SUPPORT_IDS, SUPPORT_AREAS, SUPPORT_LIMITS, ticketIds,
  buildSupportPanel, buildSupportModal, buildSupportTicket, buildSupportHelp, buildSupportStatus };

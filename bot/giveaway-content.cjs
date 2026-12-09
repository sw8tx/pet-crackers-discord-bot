'use strict';

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, MessageFlags,
  ModalBuilder, SeparatorBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const { icon, emoji, brandedPanelHeader } = require('./community-theme.cjs');

const GIVEAWAY_VERSION = 'pet-crackers-giveaways-1';
const GIVEAWAY_IDS = Object.freeze({
  create: 'pc:giveaway:create', active: 'pc:giveaway:active', help: 'pc:giveaway:help',
  form: 'pc:giveaway:form:', enter: 'pc:giveaway:enter:', leave: 'pc:giveaway:leave:',
  end: 'pc:giveaway:end:', cancel: 'pc:giveaway:cancel:',
});
const GIVEAWAY_LIMITS = Object.freeze({ prize: 100, duration: 12, winners: 2, details: 500, reason: 250 });
const text = value => new TextDisplayBuilder().setContent(value);
const separator = () => new SeparatorBuilder().setDivider(true);
const id = value => typeof value === 'string' && /^[0-9]{16,22}$/.test(value);
function requireNonce(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{24}$/.test(value)) throw new TypeError('Invalid giveaway identifier.');
  return value;
}
function button(customId, label, style, name, fallback, ids, disabled = false) {
  return new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style).setDisabled(disabled)
    .setEmoji(emoji(ids, name, fallback));
}
function safeText(value, maximum = 2200) {
  const source = String(value || '').replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '').trim();
  let output = '';
  for (const point of source) {
    const escaped = /[\\`*_{}\[\]()#+.!|>~-]/.test(point) ? '\\' + point : /[@<]/.test(point) ? point + '\u200B' : point;
    if (output.length + escaped.length > maximum) return output + '…';
    output += escaped;
  }
  return output || 'Not provided.';
}
function message(components, ephemeral = false) {
  const serialized = components.map(component => component.toJSON());
  if (serialized.reduce((sum, component) => sum + (component.content?.length || 0), 0) > 4000) throw new RangeError('Giveaway text exceeds Discord limits.');
  return { flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
    components: serialized, allowedMentions: { parse: [], repliedUser: false } };
}
function buildGiveawayPanel({ emojiIds = {} } = {}) {
  return message([
    ...brandedPanelHeader(`## ${icon(emojiIds, 'pc_gift', '🎁')} A Little Something to Celebrate`,
      'Join community giveaways right here. Open an active giveaway and choose **Enter Giveaway** — one entry per person.', 'giveaways'),
    text(`${icon(emojiIds, 'pc_trophy', '🏆')} **A fair draw**\nWinners are selected randomly from saved entries when the timer ends.\n\n`
      + `${icon(emojiIds, 'pc_bell', '🔔')} **Follow the result**\nThe original giveaway card updates with its winners. Staff confirm eligibility and arrange delivery in the server.`),
    separator(),
    new ActionRowBuilder().addComponents(
      button(GIVEAWAY_IDS.active, 'Active Giveaways', ButtonStyle.Success, 'pc_gift', '🎁', emojiIds),
      button(GIVEAWAY_IDS.help, 'How to Enter', ButtonStyle.Secondary, 'pc_book', '📖', emojiIds),
      button(GIVEAWAY_IDS.create, 'Create Giveaway', ButtonStyle.Secondary, 'pc_crown', '👑', emojiIds),
    ),
    text('-# Only administrators can create or manage giveaways. Entry is free. The bot selects winners; it does not transfer money or in-game items.'),
  ]);
}
function input(field, label, description, placeholder, optional = false, paragraph = false) {
  return new LabelBuilder().setLabel(label).setDescription(description).setTextInputComponent(
    new TextInputBuilder().setCustomId(field).setStyle(paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(!optional).setMaxLength(GIVEAWAY_LIMITS[field]).setPlaceholder(placeholder),
  );
}
function buildGiveawayModal({ nonce, kind = 'create' } = {}) {
  const modal = new ModalBuilder().setCustomId(GIVEAWAY_IDS.form + requireNonce(nonce));
  if (kind === 'cancel') return modal.setTitle('Cancel Giveaway').addLabelComponents(
    input('reason', 'Reason for cancellation', 'This reason will appear on the public giveaway card.', 'Explain why this giveaway is being cancelled.', false, true),
  );
  if (kind !== 'create') throw new TypeError('Unknown giveaway form.');
  return modal.setTitle('Create a Community Giveaway').addLabelComponents(
    input('prize', 'Prize', 'Only offer a prize your team can actually deliver.', 'Example: A custom community role'),
    input('duration', 'Duration', 'Use minutes, hours or days: 10m to 7d.', 'Examples: 30m, 1h, 2d'),
    input('winners', 'Number of winners', 'Between 1 and 10; each member can win at most once.', '1'),
    input('details', 'Details (optional)', 'Explain the prize and how staff will arrange delivery. No passwords or payment required.', 'Additional information for entrants', true, true),
  );
}
function giveawayCardIds(nonce) {
  requireNonce(nonce);
  return [GIVEAWAY_IDS.enter, GIVEAWAY_IDS.leave, GIVEAWAY_IDS.end, GIVEAWAY_IDS.cancel].map(prefix => prefix + nonce);
}
function buildGiveawayCard({ giveaway, emojiIds = {} } = {}) {
  const record = giveaway;
  if (!record || !id(record.hostId) || !['open', 'ended', 'cancelled'].includes(record.status)) throw new TypeError('Invalid giveaway.');
  requireNonce(record.nonce);
  const open = record.status === 'open';
  const entries = Object.values(record.entries).filter(entry => entry.entered).length;
  const parts = [text(`## ${icon(emojiIds, 'pc_gift', '🎁')} ${safeText(record.prize, 220)}`),
    text(`**Hosted by:** <@${record.hostId}>\n**Winners:** ${record.winnerCount} · **Entries:** ${entries}\n`
      + (open ? `**Ends:** <t:${Math.floor(record.endsAt / 1000)}:R> · <t:${Math.floor(record.endsAt / 1000)}:f>`
        : `**Status:** ${record.status === 'ended' ? '🏆 Ended' : '🔒 Cancelled'}`))];
  if (record.details) parts.push(text(safeText(record.details, 1050)));
  if (record.status === 'ended') parts.push(separator(), text(record.winners.length
    ? `### ${icon(emojiIds, 'pc_trophy', '🏆')} Congratulations!\n${record.winners.map(winner => '<@' + winner + '>').join(' · ')}\n\nStaff will confirm eligibility and arrange the advertised prize.`
    : '### No entries this time\nThis giveaway ended without any saved entries.'));
  if (record.status === 'cancelled') parts.push(separator(), text('**Cancellation reason**\n' + safeText(record.cancelReason, 550)));
  parts.push(separator(), new ActionRowBuilder().addComponents(
    button(GIVEAWAY_IDS.enter + record.nonce, 'Enter Giveaway', ButtonStyle.Success, 'pc_gift', '🎁', emojiIds, !open),
    button(GIVEAWAY_IDS.leave + record.nonce, 'Leave', ButtonStyle.Secondary, 'pc_refresh', '↩️', emojiIds, !open),
    button(GIVEAWAY_IDS.end + record.nonce, 'End Now', ButtonStyle.Secondary, 'pc_trophy', '🏆', emojiIds, !open),
    button(GIVEAWAY_IDS.cancel + record.nonce, 'Cancel', ButtonStyle.Danger, 'pc_lock', '🔒', emojiIds, !open),
  ), text('-# One free entry per person. End Now and Cancel are administrator controls. Results are saved once; no automatic redraws or private messages.'));
  return message(parts);
}
function giveawayUrl(record) {
  return [record?.guildId, record?.channelId, record?.messageId].every(id)
    ? 'https://discord.com/channels/' + record.guildId + '/' + record.channelId + '/' + record.messageId : null;
}
function buildGiveawayHelp({ emojiIds = {} } = {}) {
  return message([
    text(`## ${icon(emojiIds, 'pc_book', '📖')} How Giveaways Work`),
    text('🎁 **Enter**\nChoose **Enter Giveaway** on an open giveaway card. Your entry is saved once. **Leave** removes it before the deadline.\n\n'
      + '🏆 **The draw**\nWhen the deadline is reached, the bot randomly selects up to the advertised number of different winners from saved entries. Results appear on the same card. If the bot is offline, it completes the draw when it reconnects.\n\n'
      + '🛡️ **Keep it safe**\nEntry is free. Staff will never need your password, bot token or a payment to release a prize. Staff verify eligibility and arrange delivery; the bot does not grant game items or transfer funds.\n\n'
      + '👑 **For hosts**\nAdministrators can create giveaways lasting 10 minutes to 7 days, with 1–10 winners. End Now performs the draw early. Cancel asks for a public reason and draws nobody.'),
  ], true);
}
function buildActiveGiveaways(records = []) {
  const rows = records.slice(0, 10).map(record => {
    const url = giveawayUrl(record);
    return `**${safeText(record.prize, 220)}**\n${record.winnerCount} winner${record.winnerCount === 1 ? '' : 's'} · Ends <t:${Math.floor(record.endsAt / 1000)}:R>`
      + (url ? ` · [Open giveaway](${url})` : ' · Publishing is being checked.');
  });
  return message([text('## 🎁 Active Giveaways'), text(rows.length ? rows.join('\n\n') : '🎁 No giveaways are open right now. Check back for the next community celebration!')], true);
}
function buildGiveawayStatus(content, record) {
  const url = record && giveawayUrl(record);
  return message([text(content + (url && !record.unavailable ? '\n\n[View giveaway](' + url + ')' : ''))], true);
}
function buildGiveawayHistory({ records = [], filter = 'active', emojiIds = {} } = {}) {
  if (!['active', 'results'].includes(filter) || records.length > 5) throw new TypeError('Invalid giveaway history page.');
  const rows = records.map(record => {
    if (record.historyAvailability === 'pending') return '**Publishing is being checked.**\nThis saved giveaway will appear when its original card is confirmed.';
    if (record.historyAvailability !== 'visible') return '**Original giveaway unavailable.**\nIts removed content is not shown again here.';
    if (!['open', 'ended', 'cancelled'].includes(record.status)) throw new TypeError('Invalid saved giveaway.');
    const url = giveawayUrl(record);
    let detail = record.status === 'open' ? record.historyDrawingPending
      ? '⏳ Drawing pending · Entries are closed. Waiting for the saved result.'
      : `🎁 Open · ${record.winnerCount} winner${record.winnerCount === 1 ? '' : 's'} · Ends <t:${Math.floor(record.endsAt / 1000)}:R>`
      : record.status === 'cancelled' ? '🔒 Cancelled · ' + safeText(record.cancelReason, 160)
      : record.winners.length ? '🏆 Ended · ' + record.winners.slice(0, 3).map(winner => '<@' + winner + '>').join(' · ')
        + (record.winners.length > 3 ? ` · +${record.winners.length - 3} more on the card` : '') : '🏆 Ended · No saved entries.';
    return '**' + safeText(record.prize, 160) + '**\n' + detail + (url ? '\n[Open original giveaway](' + url + ')' : '');
  });
  return message([text(`## ${icon(emojiIds, 'pc_gift', '🎁')} ${filter === 'active' ? 'Active Giveaways' : 'Giveaway Results'}`),
    text(rows.length ? rows.join('\n\n') : filter === 'active' ? '🎁 No giveaways are open or awaiting a draw right now. Choose Saved Results to browse completed giveaways.' : '🏆 No completed giveaways have been saved yet.'),
    text('-# Only you can see this browser. Results are the saved original draw; browsing never redraws winners or sends messages. Staff arrange prize delivery.')], true);
}

module.exports = {
  GIVEAWAY_VERSION, GIVEAWAY_IDS, GIVEAWAY_LIMITS,
  buildGiveawayPanel, buildGiveawayModal, giveawayCardIds, buildGiveawayCard,
  buildGiveawayHelp, buildActiveGiveaways, buildGiveawayStatus,
  buildGiveawayHistory,
};

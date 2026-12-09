'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, MessageFlags, ModalBuilder,
  SeparatorBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const { icon, emoji, brandedPanelHeader } = require('./community-theme.cjs');

const CODE_VERSION = 'pet-crackers-game-codes-1';
const CODE_IDS = Object.freeze({ add: 'pc:codes:add', active: 'pc:codes:active', help: 'pc:codes:help',
  addForm: 'pc:codes:addform:', withdraw: 'pc:codes:withdraw:', withdrawForm: 'pc:codes:withdrawform:' });
const CODE_LIMITS = Object.freeze({ code: 40, reward: 250, days: 3, reason: 250 });
const text = value => new TextDisplayBuilder().setContent(value);
const separator = () => new SeparatorBuilder().setDivider(true);
const snowflake = value => typeof value === 'string' && /^[0-9]{16,22}$/.test(value);
function requireNonce(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{24}$/.test(value)) throw new TypeError('Invalid code identifier.');
  return value;
}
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
  const size = values => values.reduce((total, component) => total + (component.content?.length || 0)
    + (Array.isArray(component.components) ? size(component.components) : 0), 0);
  if (size(serialized) > 4000) throw new RangeError('Game Code text is too long.');
  return { flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
    components: serialized, allowedMentions: { parse: [], repliedUser: false } };
}
function button(id, label, style, name, fallback, ids, disabled = false) {
  return new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled).setEmoji(emoji(ids, name, fallback));
}
function buildGameCodePanel({ emojiIds = {}, activeCount = 0, hasRecords = false } = {}) {
  if (!Number.isInteger(activeCount) || activeCount < 0 || activeCount > 25) throw new TypeError('Invalid code count.');
  return message([
    ...brandedPanelHeader(`## ${icon(emojiIds, 'pc_key', '🔑')} Little Codes, Lovely Rewards`,
      'Official game codes listed by the Pet Crackers team. Copy a listed code and redeem it inside the game.', 'codes'),
    text(activeCount ? `**${activeCount} active code${activeCount === 1 ? '' : 's'} listed.** Open **Active Codes** to see them together.`
      : hasRecords ? '**No active codes right now.** Check back for the next team announcement.' : '**No codes published yet.** The team will share official codes here when they are ready.'),
    text('🎁 **Check the reward** · Each card explains the team-listed reward.\n⏳ **Watch the expiry** · Expired or withdrawn codes stay marked on their original cards.\n🔒 **Stay safe** · Never share account credentials to claim a code.'),
    separator(), new ActionRowBuilder().addComponents(
      button(CODE_IDS.active, 'Active Codes', ButtonStyle.Success, 'pc_key', '🔑', emojiIds),
      button(CODE_IDS.help, 'Redeem Guide', ButtonStyle.Secondary, 'pc_book', '📖', emojiIds),
      button(CODE_IDS.add, 'Add Code', ButtonStyle.Secondary, 'pc_crown', '👑', emojiIds),
    ), text('-# Add Code is for administrators. Listings are supplied by the team; the bot does not verify redemption or grant in-game items.'),
  ]);
}
function input(field, label, description, optional = false, paragraph = false) {
  return new LabelBuilder().setLabel(label).setDescription(description).setTextInputComponent(
    new TextInputBuilder().setCustomId(field).setStyle(paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(!optional).setMaxLength(CODE_LIMITS[field]),
  );
}
function buildGameCodeModal({ nonce, kind = 'add', recordNonce = null } = {}) {
  requireNonce(nonce);
  if (kind === 'withdraw') return new ModalBuilder().setCustomId(CODE_IDS.withdrawForm + requireNonce(recordNonce) + ':' + nonce)
    .setTitle('Withdraw a Game Code').addLabelComponents(
      input('reason', 'Public reason', 'Explain why the team is withdrawing this listing.', false, true),
    );
  if (kind !== 'add') throw new TypeError('Unknown code form.');
  return new ModalBuilder().setCustomId(CODE_IDS.addForm + nonce).setTitle('Publish an Official Game Code').addLabelComponents(
    input('code', 'Official code', 'Submitting publishes a team-listed code. Use letters, numbers, underscores or hyphens.'),
    input('reward', 'Reward description', 'Describe the reward the team intends this code to provide.', false, true),
    input('days', 'Expires in days (optional)', 'Enter 1–365. Leave blank when no expiry has been announced.', true),
  );
}
function gameCodeCardIds(id) { return [CODE_IDS.withdraw + requireNonce(id)]; }
function buildGameCodeCard({ code: record, emojiIds = {} } = {}) {
  if (!record || typeof record.code !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(record.code) || !snowflake(record.hostId) ||
      !['listed', 'expired', 'withdrawn'].includes(record.status)) throw new TypeError('Invalid game code.');
  requireNonce(record.nonce);
  const parts = [text(`## ${icon(emojiIds, 'pc_key', '🔑')} Game Code`), text('### `' + record.code + '`'),
    text('🎁 **Reward:** ' + safeText(record.reward, 550)),
    text(`**Status:** ${{ listed: '🟢 Listed', expired: '⌛ Expired', withdrawn: '🔒 Withdrawn' }[record.status]}\n`
      + `**Listed by:** <@${record.hostId}> · <t:${Math.floor(record.createdAt / 1000)}:f>\n`
      + (record.expiresAt === null ? '**Expiry:** No expiry announced.'
        : `**Expiry:** <t:${Math.floor(record.expiresAt / 1000)}:R> · <t:${Math.floor(record.expiresAt / 1000)}:f>`))];
  if (record.status === 'withdrawn') parts.push(text('📝 **Withdrawal reason:** ' + safeText(record.withdrawReason, 550)));
  if (record.status === 'expired') parts.push(text('This listing has reached its announced expiry. It is no longer included in Active Codes.'));
  parts.push(separator(), new ActionRowBuilder().addComponents(
    button(CODE_IDS.withdraw + record.nonce, 'Withdraw Code', ButtonStyle.Danger, 'pc_lock', '🔒', emojiIds, record.status !== 'listed'),
  ), text('-# Copy the code and redeem it inside the game. Listed by the team; redemption is not verified or guaranteed by this bot. Withdraw Code is an administrator control.'));
  return message(parts);
}
function buildActiveGameCodes(records = [], { emojiIds = {} } = {}) {
  const rows = records.slice(0, 25).map(record => {
    if (typeof record.code !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(record.code)) throw new TypeError('Invalid listed code.');
    return '`' + record.code + '` · ' + safeText(record.reward, 38) + '\n'
      + (record.expiresAt === null ? '-# No expiry announced.' : `-# Expires <t:${Math.floor(record.expiresAt / 1000)}:R>`);
  });
  return message([text(`## ${icon(emojiIds, 'pc_key', '🔑')} Active Game Codes`),
    text(rows.length ? rows.join('\n\n') : '📭 No active codes are published right now. Check the channel for the next team announcement.'),
    text('-# Redeem inside the game. The team supplies these listings; availability and rewards are not verified by the bot.')], true);
}
function buildGameCodeGuide({ emojiIds = {} } = {}) {
  return message([text(`## ${icon(emojiIds, 'pc_book', '📖')} Redeem Guide`),
    text('🔑 **Copy a listed code.** Open **Active Codes** or copy the text from a public code card.\n\n'
      + '🎮 **Redeem inside Pet Crackers.** When the game and its code redemption feature are available, follow the in-game redemption instructions. Discord buttons do not award items.\n\n'
      + '⏳ **Check its status.** Expired and withdrawn listings are removed from Active Codes. “No expiry announced” means the team has not supplied a date; it is not a promise of permanent availability.\n\n'
      + '💬 **If a code does not work,** check for typing mistakes and the in-game response, then ask the team for help. Redemption limits and actual rewards are decided by the game.\n\n'
      + '👑 **For administrators.** Add Code publishes an official team-listed code. Its exact letter case is preserved; duplicates are blocked regardless of case. Withdraw asks for a public reason.'),
    text('-# The bot lists codes and their announced expiry. It does not check game accounts, verify redemption, or distribute rewards.')], true);
}
function buildGameCodeStatus(value, record) {
  const url = record && !record.unavailable && [record.guildId, record.channelId, record.messageId].every(snowflake)
    ? 'https://discord.com/channels/' + record.guildId + '/' + record.channelId + '/' + record.messageId : null;
  return message([text(value + (url ? '\n\n[View code listing](' + url + ')' : ''))], true);
}
function buildGameCodeHistory({ records = [], filter = 'active', emojiIds = {} } = {}) {
  if (!['active', 'archive'].includes(filter) || records.length > 5) throw new TypeError('Invalid game code history page.');
  const rows = records.map(record => {
    if (record.historyAvailability === 'pending') return '⏳ **Publishing is being checked.**\nA saved listing will appear when its original card is confirmed.';
    if (record.historyAvailability !== 'visible') return '🚫 **Original listing unavailable.**\nA removed code is not shown again here.';
    if (typeof record.code !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(record.code)) throw new TypeError('Invalid code history entry.');
    const status = record.historyExpired ? '⌛ Announced expiry reached' : { listed: '🟢 Listed', expired: '⌛ Expired', withdrawn: '🔒 Withdrawn' }[record.status];
    if (!status || ![record.guildId, record.channelId, record.messageId].every(snowflake)) throw new TypeError('Invalid code history status.');
    const url = 'https://discord.com/channels/' + record.guildId + '/' + record.channelId + '/' + record.messageId;
    return '🎟️ `' + record.code + '` · **' + status + '**\n🎁 ' + safeText(record.reward, 200)
      + (record.expiresAt === null ? '\nNo expiry announced.' : `\nExpiry: <t:${Math.floor(record.expiresAt / 1000)}:f>`)
      + (record.status === 'withdrawn' ? '\nReason: ' + safeText(record.withdrawReason, 160) : '')
      + '\n🔗 [Open original listing](' + url + ')';
  });
  return message([text(`## ${icon(emojiIds, 'pc_key', '🔑')} ${filter === 'active' ? 'Active Game Codes' : 'Game Code Archive'}`),
    text(rows.length ? rows.join('\n\n') : filter === 'active' ? '📭 No active codes are published right now. Choose **Expired & Withdrawn** to browse previous listings.' : '📦 No archived code listings have been saved yet.'),
    text('-# 🔒 Only you can see this browser. Codes keep their exact original letter case. The team supplies listings; the bot does not verify redemption or award rewards.')], true);
}
module.exports = { CODE_VERSION, CODE_IDS, CODE_LIMITS, gameCodeCardIds, buildGameCodePanel, buildGameCodeModal,
  buildGameCodeCard, buildActiveGameCodes, buildGameCodeGuide, buildGameCodeStatus, buildGameCodeHistory };

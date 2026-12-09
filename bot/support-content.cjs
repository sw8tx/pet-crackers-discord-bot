'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, MessageFlags, ModalBuilder,
  SeparatorBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const { icon, emoji, brandedPanelHeader } = require('./community-theme.cjs');
const { buildLocalizedInfo, ui } = require('./localized-content.cjs');
const { term } = require('./ui-terms.cjs');
const { SUPPORT_HISTORY_LIMIT, SUPPORT_NOTE_LIMIT, validateSupportWorkflow, lastSupportNote } = require('./support-workflow.cjs');

const SUPPORT_VERSION = 'pet-crackers-support-1';
const SUPPORT_PANEL_VERSION = 'pet-crackers-support-panel-5';
const SUPPORT_IDS = Object.freeze({ select: 'pc:support:area', ingame: 'pc:support:ingame', team: 'pc:support:team', mine: 'pc:support:mine', help: 'pc:support:help', ai: 'pc:support:ai', aiTicket: 'pc:support:ai-ticket:', aiSend: 'pc:support:ai-send:',
  submit: 'pc:support:submit:', claim: 'pc:support:claim:', release: 'pc:support:release:', close: 'pc:support:close:', reopen: 'pc:support:reopen:',
  info: 'pc:support:info:', details: 'pc:support:details:', history: 'pc:support:history:', note: 'pc:support:note:',
  first: 'pc:support:first:', previous: 'pc:support:previous:', next: 'pc:support:next:', last: 'pc:support:last:' });
const SUPPORT_AREAS = Object.freeze({
  general: { group: 'support', label: 'General Support', emoji: '💬', icon: 'pc_chat', description: 'Get help from our staff for a real issue.' },
  player_report: { group: 'support', label: 'Report Someone', emoji: '🛡️', icon: 'pc_shield', description: 'Report a player or member with evidence.' },
  giveaway_host: { group: 'support', label: 'Host a Giveaway', emoji: '🎁', icon: 'pc_gift', description: 'Ask staff to review a giveaway idea.' },
  giveaway_claim: { group: 'support', label: 'Giveaway Claim', emoji: '🏆', icon: 'pc_trophy', description: 'Ask about a reward you actually won.' },
  helper_application: { group: 'support', label: 'Helper Application', emoji: '⭐', icon: 'pc_star', description: 'Apply to help the Pet Crackers community.' },
  appeal: { group: 'support', label: 'Server Appeal', emoji: '📜', icon: 'pc_scroll', description: 'Request review of a server moderation decision.' },
  partnership: { group: 'support', label: 'Partnership', emoji: '🤝', icon: 'pc_heart', description: 'Suggest a collaboration or partnership.' },
  game_bug: { group: 'ingame', label: 'Game-Breaking Bug', emoji: '🐛', icon: 'pc_alert', description: 'Report a serious exploit or broken feature.' },
  tradeban_appeal: { group: 'ingame', label: 'Tradeban Appeal', emoji: '🔄', icon: 'pc_refresh', description: 'Ask staff to review a future trade restriction.' },
  blacklist_appeal: { group: 'ingame', label: 'Blacklist Appeal', emoji: '🔒', icon: 'pc_lock', description: 'Ask staff to review a ban or blacklist.' },
  game_help: { group: 'ingame', label: 'In-Game Help', emoji: '🎮', icon: 'pc_paw', description: 'Questions about pets, coins and progression.' },
  team_creator: { group: 'team', label: 'Content Creator', emoji: '🎬', icon: 'pc_crown', description: 'Apply to create videos and streams.' },
  team_discord_mod: { group: 'team', label: 'Discord Moderator', emoji: '🛡️', icon: 'pc_shield', description: 'Apply to help moderate Discord.' },
  team_ingame_mod: { group: 'team', label: 'Ingame Moderator', emoji: '⚔️', icon: 'pc_sword', description: 'Apply for future game moderation.' },
  team_helper: { group: 'team', label: 'Helper', emoji: '💚', icon: 'pc_heart', description: 'Apply to help community members.' },
  team_tester: { group: 'team', label: 'Game Tester', emoji: '🧪', icon: 'pc_potion', description: 'Apply to test game updates.' },
});
const SUPPORT_LIMITS = Object.freeze({ subject: 100, details: 1500, username: 20 });
const text = value => new TextDisplayBuilder().setContent(value);
const separator = () => new SeparatorBuilder().setDivider(true);
function safeText(value, max) {
  const source = String(value || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '').trim();
  const output = []; let length = 0;
  for (const point of source) {
    const escaped = /[\\`*_{}\[\]()#+.!|>~-]/.test(point) ? '\\' + point : /[@<]/.test(point) ? point + '\u200B' : point;
    if (length + escaped.length > max) {
      while (length > max - 1) length -= output.pop().length;
      return output.join('') + '…';
    }
    output.push(escaped); length += escaped.length;
  }
  return output.join('') || 'Not provided.';
}
function textLength(components) {
  return components.reduce((total, component) => total + (component.content?.length || 0)
    + (Array.isArray(component.components) ? textLength(component.components) : 0)
    + (component.accessory ? textLength([component.accessory]) : 0), 0);
}
function message(components, ephemeral = false) {
  const serialized = components.map(component => component.toJSON());
  if (textLength(serialized) > 4000) throw new RangeError('Support message text is too long.');
  return { flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0), components: serialized,
    allowedMentions: { parse: [], repliedUser: false } };
}
function button(id, label, style, value, disabled = false) {
  return new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setEmoji(value).setDisabled(disabled);
}
function ticketIds(id, { legacy = false, previous = false } = {}) {
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) throw new TypeError('Invalid support ticket.');
  return [SUPPORT_IDS.claim, SUPPORT_IDS.release, SUPPORT_IDS.close, SUPPORT_IDS.reopen,
    ...(legacy ? [] : [SUPPORT_IDS.info, SUPPORT_IDS.details, SUPPORT_IDS.history]),
    ...(legacy || previous ? [] : [SUPPORT_IDS.aiTicket])].map(prefix => prefix + id);
}
function historyIds(id) {
  ticketIds(id);
  return ['first', 'previous', 'next', 'last'].map(action => SUPPORT_IDS[action] + id);
}
function buildSupportPanel({ emojiIds = {} } = {}) {
  const menu = (group, id, placeholder) => new StringSelectMenuBuilder().setCustomId(id)
    .setPlaceholder(placeholder).setMinValues(1).setMaxValues(1)
    .addOptions(Object.entries(SUPPORT_AREAS).filter(([, area]) => area.group === group)
      .map(([key, area]) => new StringSelectMenuOptionBuilder()
        .setLabel(area.label).setDescription(area.description).setValue(key)
        .setEmoji(emoji(emojiIds, area.icon, area.emoji))));
  const entry = (key, fallback, title, description) =>
    icon(emojiIds, key, fallback) + ' **' + title + '** · ' + description;
  return message([
    ...brandedPanelHeader(
      '## ' + icon(emojiIds, 'pc_ticket', '🎟️') + ' Pet Crackers · Support Desk',
      '💜 Need a hand, spotted a problem, or want to join our team?\n'
        + 'Choose the matching option below. A **private ticket** keeps your request between you and the team. ✨',
      'support'),
    separator(),
    text('### 01 · ' + icon(emojiIds, 'pc_chat', '💬') + ' Support Options\n'
      + [
        entry('pc_chat', '💬', 'General Support', 'Questions about our community, your account or Discord.'),
        entry('pc_shield', '🛡️', 'Report Someone', 'Report a player or member with clear evidence.'),
        entry('pc_gift', '🎁', 'Host a Giveaway', 'Share your giveaway idea for staff approval.'),
        entry('pc_trophy', '🏆', 'Giveaway Claim', 'Claim a prize you have legitimately won.'),
        entry('pc_star', '⭐', 'Helper Application', 'Tell us how you would help the community.'),
        entry('pc_scroll', '📜', 'Server Appeal', 'Ask our staff to review a moderation decision.'),
        entry('pc_heart', '💜', 'Partnership', 'Suggest a collaboration with Pet Crackers.'),
      ].join('\n')),
    new ActionRowBuilder().addComponents(menu('support', SUPPORT_IDS.select, 'Support Options')),
    separator(),
    text('### 02 · ' + icon(emojiIds, 'pc_paw', '🐾') + ' Ingame Options\n'
      + [
        entry('pc_alert', '🐛', 'Game-Breaking Bug', 'Report a serious bug or exploit affecting gameplay.'),
        entry('pc_refresh', '🔄', 'Tradeban Appeal', 'Request a review of a trading restriction.'),
        entry('pc_lock', '🔒', 'Blacklist Appeal', 'Appeal a game, item or other blacklist.'),
        entry('pc_boost', '🎮', 'In-Game Help', 'Ask about pets, worlds, upgrades or progression.'),
      ].join('\n')),
    new ActionRowBuilder().addComponents(menu('ingame', SUPPORT_IDS.ingame, 'Ingame Options')),
    separator(),
    text('### 03 · ' + icon(emojiIds, 'pc_crown', '👑') + ' Join the Team\n'
      + [
        entry('pc_crown', '🎬', 'Content Creator', 'Create videos, livestreams and posts about our game.'),
        entry('pc_shield', '🛡️', 'Discord Moderator', 'Help maintain a friendly and safe Discord server.'),
        entry('pc_alert', '⚔️', 'Ingame Moderator', 'Apply to help keep the future game fair.'),
        entry('pc_heart', '💚', 'Helper', 'Support players and answer community questions.'),
        entry('pc_potion', '🧪', 'Game Tester', 'Test new features and share useful feedback.'),
      ].join('\n')),
    new ActionRowBuilder().addComponents(menu('team', SUPPORT_IDS.team, 'Join the Team')),
    separator(),
    new ActionRowBuilder().addComponents(
      button(SUPPORT_IDS.ai, 'Get Help from Our AI', ButtonStyle.Success, emoji(emojiIds, 'pc_code', '🤖')),
      button(SUPPORT_IDS.mine, 'My Ticket', ButtonStyle.Primary, emoji(emojiIds, 'pc_mail', '💌')),
      button(SUPPORT_IDS.help, 'Helpful Info', ButtonStyle.Secondary, emoji(emojiIds, 'pc_book', '📖')),
    ),
    text('-# ' + icon(emojiIds, 'pc_lock', '🔒')
      + ' One active ticket per member · Team applications are reviewed by staff, never automatically approved.\n'
      + '-# ' + icon(emojiIds, 'pc_sparkles', '✨')
      + ' AI replies may be inaccurate. Only your question goes to Google Gemini (which may use it to improve products), not your whole ticket.\n'
      + '-# Never share passwords, login codes or API keys.'),
  ]);
}
function buildSupportModal({ nonce, kind, locale = 'en' }) {
  ticketIds(nonce);
  if (!SUPPORT_AREAS[kind]) throw new TypeError('Unknown support area.');
  const input = (id, label, description, required, style) => new LabelBuilder().setLabel(label).setDescription(description).setTextInputComponent(
    new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(required).setMaxLength(SUPPORT_LIMITS[id]),
  );
  return new ModalBuilder().setCustomId(SUPPORT_IDS.submit + nonce).setTitle('Support · ' + SUPPORT_AREAS[kind].label).addLabelComponents(
    input('subject', term(locale, 'subject'), locale === 'en' ? 'Give your request a short, clear title.' : term(locale, 'description'), true, TextInputStyle.Short),
    input('details', term(locale, 'details'), locale === 'en' ? 'Explain what happened and what help you need. Attach evidence in the private channel afterwards.' : term(locale, 'description'), true, TextInputStyle.Paragraph),
    input('username', term(locale, 'username'), 'Username only. Never enter a password.', false, TextInputStyle.Short),
  );
}
function buildSupportTicket(record, { emojiIds = {} } = {}) {
  ticketIds(record.nonce);
  const open = record.status === 'open';
  const closed = record.status === 'closed';
  const workflow = record.workflow ? validateSupportWorkflow(record.workflow, record.userId) : null;
  const note = lastSupportNote(record);
  const full = (workflow?.history.length || 0) >= SUPPORT_HISTORY_LIMIT - 1;
  const status = ({ preparing: 'Preparing', open: workflow?.stage === 'waiting_on_member' ? 'Waiting for member' : 'Waiting for team',
    closing: 'Closing', closed: 'Closed', reopening: 'Reopening' })[record.status];
  const area = SUPPORT_AREAS[record.kind];
  if (!area || !status) throw new TypeError('Invalid support ticket.');
  return message([
    text(`## ${icon(emojiIds, 'pc_ticket', '🎟️')} ${area.label}`),
    text(`**Opened by:** <@${record.userId}> · <t:${Math.floor(record.createdAt / 1000)}:f>\n**Status:** ${status}\n**Assigned to:** ${record.assigneeId ? '<@' + record.assigneeId + '>' : 'Waiting for a team member'}`),
    separator(), text('### ' + safeText(record.subject, 200)), text(safeText(record.details, note ? 900 : 1800)),
    text('**Roblox username:** ' + safeText(record.username, 40)),
    ...(note ? [separator(), text((note.kind === 'request_info' ? '### 💬 Latest team question' : '### 📝 Latest details')
      + `\n<@${note.actorId}> · <t:${Math.floor(note.at / 1000)}:f>\n` + safeText(note.text, 1100))] : []),
    text('-# Preview above · Ticket History contains the full original request and every recorded update.'),
    separator(), new ActionRowBuilder().addComponents(
      button(SUPPORT_IDS.details + record.nonce, 'Add Details', ButtonStyle.Primary, emoji(emojiIds, 'pc_scroll', '📝'), !open || full),
      button(SUPPORT_IDS.info + record.nonce, 'Request Info', ButtonStyle.Secondary, emoji(emojiIds, 'pc_chat', '💬'), !open || full),
      button(SUPPORT_IDS.history + record.nonce, 'Ticket History', ButtonStyle.Secondary, emoji(emojiIds, 'pc_book', '📖'), !open && !closed),
    ),
    new ActionRowBuilder().addComponents(
      button(SUPPORT_IDS.aiTicket + record.nonce, 'Get Help from Our AI', ButtonStyle.Success, emoji(emojiIds, 'pc_code', '🤖'), !open),
    ),
    separator(), new ActionRowBuilder().addComponents(
      button(SUPPORT_IDS.claim + record.nonce, 'Claim', ButtonStyle.Success, emoji(emojiIds, 'pc_check', '✅'), !open || !!record.assigneeId || full),
      button(SUPPORT_IDS.release + record.nonce, 'Release', ButtonStyle.Secondary, emoji(emojiIds, 'pc_refresh', '↩️'), !open || !record.assigneeId || full),
      button(SUPPORT_IDS.close + record.nonce, 'Close Ticket', ButtonStyle.Danger, emoji(emojiIds, 'pc_lock', '🔒'), !open),
      button(SUPPORT_IDS.reopen + record.nonce, 'Reopen', ButtonStyle.Secondary, emoji(emojiIds, 'pc_key', '🔓'), !closed || full),
    ),
    text(full ? '-# This ticket’s recorded activity is full. History remains available and an open ticket can still be closed. Open a new ticket for further updates.'
      : closed ? '-# Archived and read-only. You or an administrator can reopen this same channel when you have no other active support ticket.'
        : '-# Use Add Details to reply to a question. Upload screenshots or files directly in this private channel. Claim and Request Info are administrator actions.'),
  ]);
}
function buildSupportAiModal(formNonce, locale = 'en') {
  ticketIds(formNonce);
  return new ModalBuilder().setCustomId(SUPPORT_IDS.aiSend + formNonce)
    .setTitle('Pet Crackers · ' + ui(locale, 'ai'))
    .addLabelComponents(new LabelBuilder().setLabel(term(locale, 'question'))
      .setDescription(term(locale, 'questionPrivacy').length <= 100 ? term(locale, 'questionPrivacy') : 'Your question goes to Google Gemini and may be used to improve its products. Never share secrets.')
      .setTextInputComponent(new TextInputBuilder().setCustomId('question')
        .setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(5)
        .setMaxLength(800).setPlaceholder('Example: How will Pet Crackers pets and rebirths work?')));
}
function buildSupportActionModal({ nonce, action }) {
  ticketIds(nonce);
  const asking = action === 'request_info';
  if (!asking && action !== 'add_details') throw new TypeError('Unknown support action.');
  return new ModalBuilder().setCustomId(SUPPORT_IDS.note + nonce)
    .setTitle(asking ? 'Request More Information' : 'Add Support Details').addLabelComponents(
      new LabelBuilder().setLabel(asking ? 'What information do you need?' : 'What would you like to add?')
        .setDescription('Saved in this private ticket’s activity. Upload evidence directly in the ticket channel.')
        .setTextInputComponent(new TextInputBuilder().setCustomId('note').setStyle(TextInputStyle.Paragraph)
          .setRequired(true).setMinLength(1).setMaxLength(SUPPORT_NOTE_LIMIT)
          .setPlaceholder(asking ? 'Example: Which device were you using, and when did this happen?' : 'Answer the team’s question or add useful details.')),
    );
}
function buildSupportHistory(record, view, { emojiIds = {} } = {}) {
  const controls = historyIds(view.nonce);
  const workflow = record.workflow ? validateSupportWorkflow(record.workflow, record.userId) : null;
  const history = workflow?.history || [];
  if (!Number.isSafeInteger(view.page) || !Number.isSafeInteger(view.entryCount) || view.page < 0 || view.page > view.entryCount ||
      view.entryCount > history.length || !Number.isSafeInteger(view.createdAt) || view.createdAt < 0 || !SUPPORT_AREAS[record.kind]) throw new TypeError('Invalid support history view.');
  const components = [text(`## ${icon(emojiIds, 'pc_book', '📖')} Ticket History`)];
  if (view.page === 0) components.push(
    text(`**${SUPPORT_AREAS[record.kind].label}** · Opened by <@${record.userId}>\n**Created:** <t:${Math.floor(record.createdAt / 1000)}:f>`),
    separator(), text('📝 **Subject**\n' + safeText(record.subject, SUPPORT_LIMITS.subject * 2)),
    text('📩 **Original request**\n' + safeText(record.details, SUPPORT_LIMITS.details * 2)),
    text('🐾 **Roblox username:** ' + safeText(record.username, SUPPORT_LIMITS.username * 2)),
  );
  else {
    const entry = history[view.page - 1];
    const title = ({ claimed: 'Ticket claimed', released: 'Claim released', request_info: 'Team question',
      add_details: 'Additional details', closed: 'Ticket closed', reopened: 'Ticket reopened' })[entry.kind];
    components.push(text(`### ${title}\n<@${entry.actorId}> · <t:${Math.floor(entry.at / 1000)}:f>`));
    if (entry.text) components.push(separator(), text(safeText(entry.text, SUPPORT_NOTE_LIMIT * 2)));
  }
  components.push(separator(), new ActionRowBuilder().addComponents(
    button(controls[0], 'First', ButtonStyle.Secondary, { name: '⏮️' }, view.page === 0),
    button(controls[1], 'Previous', ButtonStyle.Secondary, { name: '⬅️' }, view.page === 0),
    button(controls[2], 'Next', ButtonStyle.Primary, { name: '➡️' }, view.page === view.entryCount),
    button(controls[3], 'Last', ButtonStyle.Secondary, { name: '⏭️' }, view.page === view.entryCount),
  ));
  components.push(text(`-# Page ${view.page + 1} of ${view.entryCount + 1} · ${view.page === 0 ? 'Original request' : 'Recorded activity'}\n`
    + `-# Snapshot: <t:${Math.floor(view.createdAt / 1000)}:f>. Open Ticket History again for new activity.\n`
    + '-# Chat messages and files remain in the ticket channel; this view contains the form and button-recorded actions.'
    + (workflow?.legacy || !workflow ? '\n-# Earlier actions before this activity log began were not recorded.' : '')));
  return message(components, true);
}
function buildSupportHelp({ channels = {}, emojiIds = {}, locale = 'en' } = {}) {
  if (locale !== 'en') return buildLocalizedInfo('support', { channels, locale });
  const bugChannel = /^[0-9]{16,22}$/.test(channels['bug-reports'] || '') ? `<#${channels['bug-reports']}>` : '**#bug-reports**';
  return message([
    text(`## ${icon(emojiIds, 'pc_book', '📖')} Helpful Support Info`),
    text('📝 **Explain the issue clearly.** Tell us what happened, when it happened and what result you are hoping for.\n\n'
      + '📎 **Add evidence after opening.** Upload screenshots or files directly in your private ticket. Avoid personal information and account credentials.\n\n'
      + `🐛 **Found a game bug?** Use ${bugChannel} for the dedicated bug-report form.\n\n`
      + '🎬 **Applying as a Tester or Creator?** Use the separate application panel in this support channel.\n\n'
      + '💬 **Keep the team updated.** Use Add Details to answer a question. Ticket History shows the original request and actions recorded with the ticket buttons.\n\n'
      + '🕓 **Keep the conversation together.** One support ticket can be active at a time. Closed tickets keep their messages and files and may be reopened while activity capacity remains.'),
    text('-# Tickets are visible to you, the bot and server administrators. Appeals and partnerships are reviewed individually; submission does not guarantee approval.'),
  ], true);
}
function buildSupportStatus(value, channelId) {
  return message([text(value + (/^[0-9]{16,22}$/.test(channelId || '') ? '\n\n<#' + channelId + '>' : ''))], true);
}

module.exports = { SUPPORT_VERSION, SUPPORT_PANEL_VERSION, SUPPORT_IDS, SUPPORT_AREAS, SUPPORT_LIMITS, ticketIds, historyIds,
  buildSupportPanel, buildSupportModal, buildSupportAiModal, buildSupportActionModal, buildSupportTicket, buildSupportHistory, buildSupportHelp, buildSupportStatus };

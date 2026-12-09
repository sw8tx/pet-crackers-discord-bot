'use strict';

const { ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, MessageFlags, ModalBuilder,
  SeparatorBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const { icon, emoji, brandedPanelHeader } = require('./community-theme.cjs');
const { SUPPORT_HISTORY_LIMIT, SUPPORT_NOTE_LIMIT, validateSupportWorkflow, lastSupportNote } = require('./support-workflow.cjs');

const SUPPORT_VERSION = 'pet-crackers-support-1';
const SUPPORT_PANEL_VERSION = 'pet-crackers-support-panel-2';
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
  return message([
    ...brandedPanelHeader(`## ${icon(emojiIds, 'pc_ticket', '🎟️')} Pet Crackers Support Desk`,
      'Choose a category below to create a **private ticket**. Our team reviews requests individually, while our AI can answer common questions instantly when configured.', 'support'),
    text('### 💬 Support Options\n'
      + '**General Support** · Community questions or account help\n'
      + '**Report Someone** · Serious issues with evidence\n'
      + '**Host a Giveaway** · Submit a giveaway proposal\n'
      + '**Giveaway Claim** · Claim a legitimately won prize\n'
      + '**Helper Application** · Volunteer for the community\n'
      + '**Server Appeal / Partnership** · Formal reviews and collaborations'),
    new ActionRowBuilder().addComponents(menu('support', SUPPORT_IDS.select, 'Support Options')),
    separator(),
    text('### 🎮 Ingame Options\n'
      + '**Game-Breaking Bug** · Critical bugs or exploits\n'
      + '**Tradeban Appeal** · Request a restriction review\n'
      + '**Blacklist Appeal** · Request a blacklist review\n'
      + '**In-Game Help** · Pets, worlds, progression and future features'),
    new ActionRowBuilder().addComponents(menu('ingame', SUPPORT_IDS.ingame, 'Ingame Options')),
    separator(),
    text('### 👑 Join the Team\n'
      + '🎬 Content Creator · 🛡️ Discord Moderator · ⚔️ Ingame Moderator · 💚 Helper · 🧪 Game Tester'),
    new ActionRowBuilder().addComponents(menu('team', SUPPORT_IDS.team, 'Join the Team')),
    separator(),
    new ActionRowBuilder().addComponents(
      button(SUPPORT_IDS.ai, 'Get Help from Our AI', ButtonStyle.Success, emoji(emojiIds, 'pc_code', '🤖')),
      button(SUPPORT_IDS.mine, 'My Ticket', ButtonStyle.Primary, emoji(emojiIds, 'pc_mail', '📂')),
      button(SUPPORT_IDS.help, 'Helpful Info', ButtonStyle.Secondary, emoji(emojiIds, 'pc_book', '📖')),
    ),
    text('-# Only one active ticket per member. AI help is optional and may be unavailable until connected. Ask your question in the AI form; it is sent to OpenAI, never your whole ticket or attachments. Do not send passwords, recovery codes or API keys.'),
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
function buildSupportAiModal(formNonce) {
  ticketIds(formNonce);
  return new ModalBuilder().setCustomId(SUPPORT_IDS.aiSend + formNonce)
    .setTitle('Pet Crackers · AI Help')
    .addLabelComponents(new LabelBuilder().setLabel('What do you need help with?')
      .setDescription('Only this question is sent to OpenAI. Do not share passwords, private reports or recovery codes.')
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
    separator(), text('**Subject**\n' + safeText(record.subject, SUPPORT_LIMITS.subject * 2)),
    text('**Original request**\n' + safeText(record.details, SUPPORT_LIMITS.details * 2)),
    text('**Roblox username:** ' + safeText(record.username, SUPPORT_LIMITS.username * 2)),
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
function buildSupportHelp({ channels = {}, emojiIds = {} } = {}) {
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

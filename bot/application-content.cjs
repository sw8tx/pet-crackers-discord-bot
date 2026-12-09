'use strict';

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, MessageFlags,
  ModalBuilder, SeparatorBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle,
  StringSelectMenuBuilder, StringSelectMenuOptionBuilder,
} = require('discord.js');
const { icon, emoji, brandedPanelHeader } = require('./community-theme.cjs');
const { SUPPORT_IDS, SUPPORT_AREAS } = require('./support-content.cjs');
const { APPLICATION_HISTORY_LIMIT, APPLICATION_NOTE_LIMIT, validateApplicationWorkflow, lastApplicationNote } = require('./application-workflow.cjs');

const APPLICATION_VERSION = 'pet-crackers-applications-1';
const APPLICATION_PANEL_VERSION = 'pet-crackers-applications-portal-3';
const APPLICATION_IDS = Object.freeze({
  tester: 'pc:apply:tester', creator: 'pc:apply:creator', mine: 'pc:apply:mine',
  submit: 'pc:apply:submit:', approve: 'pc:apply:approve:', decline: 'pc:apply:decline:',
  claim: 'pc:apply:claim:', release: 'pc:apply:release:', info: 'pc:apply:info:', details: 'pc:apply:details:',
  history: 'pc:apply:history:', first: 'pc:apply:first:', previous: 'pc:apply:previous:', next: 'pc:apply:next:', last: 'pc:apply:last:',
});
const APPLICATION_LIMITS = Object.freeze({
  username: 20, devices: 100, availability: 150, motivation: 900,
  profiles: 300, samples: 300, plan: 600, reason: 250,
});
const APPLICATION_FIELDS = Object.freeze({
  tester: ['username', 'devices', 'availability', 'motivation'],
  creator: ['username', 'profiles', 'samples', 'plan', 'availability'],
});
const ROLE_NAMES = Object.freeze({ tester: 'Tester', creator: 'Content Creator' });
const FIELD_HEADINGS = Object.freeze({ username: 'Roblox username', devices: 'Devices', availability: 'Availability', motivation: 'Motivation',
  profiles: 'Public profiles', samples: 'Content examples', plan: 'Content plan' });
const text = value => new TextDisplayBuilder().setContent(value);
const button = (id, label, style, emoji) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setEmoji(emoji);
function safeText(value, limit = 2000) {
  const clean = String(value || '').replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '').trim();
  let result = '';
  for (const point of clean) {
    const escaped = /[\\`*_{}\[\]()#+.!|>~-]/.test(point) ? '\\' + point : /[@<]/.test(point) ? point + '\u200B' : point;
    if (result.length + escaped.length > limit) return result + '…';
    result += escaped;
  }
  return result || 'Not provided.';
}
function message(components, ephemeral = false) {
  const serialized = components.map(component => component.toJSON());
  const length = values => values.reduce((sum, component) => sum + (component.content?.length || 0)
    + length(component.components || []) + (component.accessory ? length([component.accessory]) : 0), 0);
  const total = length(serialized);
  if (total > 4000) throw new RangeError('Application messages must fit Discord text limits.');
  return { flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
    components: serialized, allowedMentions: { parse: [], repliedUser: false } };
}
function requireNonce(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{24}$/.test(value)) throw new TypeError('Invalid application nonce.');
  return value;
}
function supportMenu(group, id, label, emojiIds) {
  return new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(label).setMinValues(1).setMaxValues(1)
    .addOptions(Object.entries(SUPPORT_AREAS).filter(([, area]) => area.group === group)
      .map(([key, area]) => new StringSelectMenuOptionBuilder().setValue(key)
        .setLabel(area.label).setDescription(area.description)
        .setEmoji(emoji(emojiIds, area.icon, area.emoji))));
}
function buildApplicationPanel({ emojiIds = {} } = {}) {
  return message([
    ...brandedPanelHeader('## ' + icon(emojiIds, 'pc_crown', '🌟') + ' Join the Pet Crackers Team',
      'Help shape **Pet Crackers** before launch and beyond. Choose the role that suits you.', 'applications'),
    text('🧪 **Tester**\nTry upcoming features, report clear bugs and share thoughtful feedback. Tell us your Roblox username, devices and availability.\n\n'
      + '🎬 **Content Creator**\nMake original Pet Crackers videos, streams or posts. Share your public profiles, example content and your plans.'),
    new SeparatorBuilder().setDivider(true),
    new ActionRowBuilder().addComponents(
      button(APPLICATION_IDS.tester, 'Apply for Tester', ButtonStyle.Success, emoji(emojiIds, 'pc_potion', '🧪')),
      button(APPLICATION_IDS.creator, 'Apply as Creator', ButtonStyle.Primary, emoji(emojiIds, 'pc_crown', '🎬')),
      button(APPLICATION_IDS.mine, 'My Applications', ButtonStyle.Secondary, emoji(emojiIds, 'pc_scroll', '📂')),
    ),
    text('-# Your form opens a private application channel. One pending application per type. Administrators review applications; approval adds the matching Discord role. Game access and rewards are announced separately.'),
    new SeparatorBuilder().setDivider(true),
    text('### 🎟️ Pet Crackers Support Desk\n'
      + 'Choose a category below to open a private support ticket. Your ticket is visible only to you and the server administrators.'),
    text('**💬 Support Options**\nGeneral Support · Report Someone · Host a Giveaway · Giveaway Claim · Helper Application · Server Appeal · Partnership'),
    new ActionRowBuilder().addComponents(supportMenu('support', SUPPORT_IDS.select, 'Support Options', emojiIds)),
    text('**🎮 Ingame Options**\nGame-Breaking Bug · Tradeban Appeal · Blacklist Appeal · In-Game Help'),
    new ActionRowBuilder().addComponents(supportMenu('ingame', SUPPORT_IDS.ingame, 'Ingame Options', emojiIds)),
    text('**👑 Join the Team**\n🎬 Content Creator · 🛡️ Discord Moderator · ⚔️ Ingame Moderator · 💚 Helper · 🧪 Game Tester'),
    new ActionRowBuilder().addComponents(supportMenu('team', SUPPORT_IDS.team, 'Join the Team', emojiIds)),
    new ActionRowBuilder().addComponents(
      button(SUPPORT_IDS.ai, 'Get Help from Our AI', ButtonStyle.Success, emoji(emojiIds, 'pc_code', '🤖')),
    ),
    text('-# AI help answers only questions you explicitly submit and may be inaccurate. Staff handle appeals, reports and approvals. Do not send passwords, account tokens or recovery codes.'),
  ]);
}
function label(id, title, description, placeholder, short = false) {
  return new LabelBuilder().setLabel(title).setDescription(description).setTextInputComponent(
    new TextInputBuilder().setCustomId(id).setStyle(short ? TextInputStyle.Short : TextInputStyle.Paragraph)
      .setRequired(true).setMinLength(1).setMaxLength(APPLICATION_LIMITS[id]).setPlaceholder(placeholder),
  );
}
function buildApplicationModal({ nonce, kind }) {
  const modal = new ModalBuilder().setCustomId(APPLICATION_IDS.submit + requireNonce(nonce));
  if (['request_info', 'add_details'].includes(kind)) {
    const asking = kind === 'request_info';
    return modal.setTitle(asking ? 'Request Application Details' : 'Add Application Details').addLabelComponents(
      new LabelBuilder().setLabel(asking ? 'What would you like to ask?' : 'What would you like to add?')
        .setDescription('Saved in this private application. You can upload evidence directly in its channel.')
        .setTextInputComponent(new TextInputBuilder().setCustomId('note').setStyle(TextInputStyle.Paragraph)
          .setRequired(true).setMinLength(1).setMaxLength(APPLICATION_NOTE_LIMIT)
          .setPlaceholder(asking ? 'Ask for the information you need to review this application.' : 'Answer the team’s question or add useful details.')),
    );
  }
  if (kind === 'decline') return modal.setTitle('Decline Application').addLabelComponents(
    label('reason', 'Reason for declining', 'The applicant can read this reason in their private application.', 'Explain briefly and kindly what is missing.'),
  );
  if (!APPLICATION_FIELDS[kind]) throw new TypeError('Unknown application type.');
  modal.setTitle(kind === 'tester' ? 'Apply for Tester' : 'Apply as Content Creator');
  const username = label('username', 'Roblox username', 'Your account username, not your password or display name.', 'YourRobloxUsername', true);
  const availability = label('availability', 'Availability', 'Approximate hours per week and your time zone. No personal schedule needed.', 'Example: Around 3 hours a week, CET');
  if (kind === 'tester') return modal.addLabelComponents(username,
    label('devices', 'Devices', 'Which devices could you use for testing?', 'Example: Windows PC and Android phone', true),
    availability,
    label('motivation', 'Why would you like to test?', 'Describe how you would give useful feedback. Previous experience is optional.', 'Tell us what you would bring to the testing team.'),
  );
  return modal.addLabelComponents(username,
    label('profiles', 'Public creator profiles', 'Share the public channel or profile links you want reviewed.', 'Your YouTube, TikTok, Twitch or other public profile links'),
    label('samples', 'Examples of your content', 'Share public links to your own videos, streams or posts.', 'Links to a few examples of your work'),
    label('plan', 'Your Pet Crackers content plan', 'Tell us what you want to make and how you would present the game.', 'Your ideas for videos, streams or posts'),
    availability,
  );
}
function privateIds(id, { legacy = false } = {}) {
  requireNonce(id);
  return ['approve', 'decline', ...(legacy ? [] : ['claim', 'release', 'info', 'details', 'history'])]
    .map(action => APPLICATION_IDS[action] + id);
}
function applicationHistoryIds(id) {
  requireNonce(id);
  return ['first', 'previous', 'next', 'last'].map(action => APPLICATION_IDS[action] + id);
}
function buildApplicationSummary(record, { emojiIds = {} } = {}) {
  requireNonce(record.nonce);
  if (!ROLE_NAMES[record.kind] || !/^[0-9]{16,22}$/.test(record.userId)) throw new TypeError('Invalid application.');
  const final = ['approved', 'declined'].includes(record.status);
  const workflow = record.workflow ? validateApplicationWorkflow(record.workflow, record.userId) : null;
  const note = lastApplicationNote(record);
  const full = (workflow?.history.length || 0) >= APPLICATION_HISTORY_LIMIT;
  const pending = record.status === 'pending';
  const stage = ({ pending: workflow?.stage === 'waiting_on_applicant' ? '💬 Waiting for applicant' : '🕓 Waiting for review',
    preparing: '🕓 Preparing application', approving: '⏳ Approval in progress', declining: '⏳ Decision in progress',
    approved: '✅ Approved', declined: '🔒 Declined' })[record.status] || '🕓 Pending review';
  const fields = APPLICATION_FIELDS[record.kind].map(key => '**' + FIELD_HEADINGS[key] + '**\n'
    + safeText(record.fields[key], Math.min(APPLICATION_LIMITS[key] * 2, 220))).join('\n\n');
  const parts = [text('## ' + (record.kind === 'tester' ? icon(emojiIds, 'pc_potion', '🧪') + ' Tester Application'
    : icon(emojiIds, 'pc_crown', '🎬') + ' Content Creator Application')),
    text('**Applicant:** <@' + record.userId + '>\n**Status:** ' + stage
      + '\n**Reviewer:** ' + (workflow?.assigneeId ? '<@' + workflow.assigneeId + '>' : 'Not assigned')),
    new SeparatorBuilder().setDivider(true), text(fields)];
  if (note) parts.push(new SeparatorBuilder().setDivider(true), text((note.kind === 'request_info' ? '### 💬 Latest team question' : '### 📝 Latest details')
    + '\n<@' + note.actorId + '> · <t:' + Math.floor(note.at / 1000) + ':f>\n' + safeText(note.text, 800)));
  parts.push(text('-# Preview above · Application History contains your full form and every update recorded with these buttons.'));
  if (final && record.decision) parts.push(new SeparatorBuilder().setDivider(true), text(record.status === 'approved'
    ? '🎉 Your **' + ROLE_NAMES[record.kind] + '** Discord role has been added. Game access, benefits and next steps will be announced separately.'
    : '**Decision reason**\n' + safeText(record.decision.reason, APPLICATION_LIMITS.reason * 2)));
  parts.push(new SeparatorBuilder().setDivider(true), new ActionRowBuilder().addComponents(
    button(APPLICATION_IDS.approve + record.nonce, 'Approve', ButtonStyle.Success, emoji(emojiIds, 'pc_check', '✅')).setDisabled(!pending),
    button(APPLICATION_IDS.decline + record.nonce, 'Decline', ButtonStyle.Danger, emoji(emojiIds, 'pc_lock', '🔒')).setDisabled(!pending),
    button(APPLICATION_IDS.claim + record.nonce, 'Claim', ButtonStyle.Secondary, emoji(emojiIds, 'pc_shield', '🛡️')).setDisabled(!pending || !!workflow?.assigneeId || full),
    button(APPLICATION_IDS.release + record.nonce, 'Release', ButtonStyle.Secondary, emoji(emojiIds, 'pc_refresh', '↩️')).setDisabled(!pending || !workflow?.assigneeId || full),
  ), new ActionRowBuilder().addComponents(
    button(APPLICATION_IDS.info + record.nonce, 'Request Info', ButtonStyle.Secondary, emoji(emojiIds, 'pc_chat', '💬')).setDisabled(!pending || full),
    button(APPLICATION_IDS.details + record.nonce, 'Add Details', ButtonStyle.Primary, emoji(emojiIds, 'pc_scroll', '📝')).setDisabled(!pending || full),
    button(APPLICATION_IDS.history + record.nonce, 'Application History', ButtonStyle.Secondary, emoji(emojiIds, 'pc_book', '📖')).setDisabled(!pending && !final),
  ), text(final ? '-# Archived and read-only. Your original form, recorded updates and saved decision remain available in Application History.'
    : full ? '-# Recorded activity is full. History remains available and an administrator can still approve or decline. Messages and files stay in this private channel.'
      : '-# Use Add Details to answer the team. Review, assignment and Request Info are administrator actions. Upload evidence directly in this private channel.'));
  return message(parts);
}
function buildApplicationHistory(record, view, { emojiIds = {} } = {}) {
  const ids = applicationHistoryIds(view.nonce);
  const workflow = record.workflow ? validateApplicationWorkflow(record.workflow, record.userId) : null;
  const history = workflow?.history || [];
  const lastPage = view.entryCount + (view.includeDecision ? 1 : 0);
  if (!ROLE_NAMES[record.kind] || !Number.isSafeInteger(view.page) || !Number.isSafeInteger(view.entryCount) ||
      view.entryCount < 0 || view.entryCount > history.length || view.page < 0 || view.page > lastPage ||
      typeof view.includeDecision !== 'boolean' || (view.includeDecision && !record.decision) ||
      !Number.isSafeInteger(view.createdAt) || view.createdAt < 0) throw new TypeError('Invalid application history view.');
  const components = [text('## ' + icon(emojiIds, 'pc_book', '📖') + ' Application History')];
  if (view.page === 0) {
    components.push(text('**' + ROLE_NAMES[record.kind] + ' application** · <@' + record.userId + '>\n**Submitted:** <t:' + Math.floor(record.createdAt / 1000) + ':f>'),
      new SeparatorBuilder().setDivider(true));
    for (const key of APPLICATION_FIELDS[record.kind]) components.push(text('**' + FIELD_HEADINGS[key] + '**\n' + safeText(record.fields[key], APPLICATION_LIMITS[key] * 2)));
  } else if (view.page <= view.entryCount) {
    const entry = history[view.page - 1];
    const heading = ({ claimed: 'Review claimed', released: 'Review released', request_info: 'Team question', add_details: 'Additional details' })[entry.kind];
    components.push(text('### ' + heading + '\n<@' + entry.actorId + '> · <t:' + Math.floor(entry.at / 1000) + ':f>'));
    if (entry.text) components.push(new SeparatorBuilder().setDivider(true), text(safeText(entry.text, APPLICATION_NOTE_LIMIT * 2)));
  } else {
    const decision = record.decision;
    components.push(text('### ' + (decision.action === 'approve' ? 'Approved' : 'Declined') + '\n**Reviewed by:** <@' + decision.actorId + '>\n<t:' + Math.floor(decision.at / 1000) + ':f>'),
      new SeparatorBuilder().setDivider(true), text(decision.action === 'approve'
        ? 'The **' + ROLE_NAMES[record.kind] + '** Discord role was confirmed. Game access and benefits are announced separately.'
        : '**Decision reason**\n' + safeText(decision.reason, APPLICATION_LIMITS.reason * 2)));
  }
  components.push(new SeparatorBuilder().setDivider(true), new ActionRowBuilder().addComponents(
    button(ids[0], 'First', ButtonStyle.Secondary, '⏮️').setDisabled(view.page === 0),
    button(ids[1], 'Previous', ButtonStyle.Secondary, '⬅️').setDisabled(view.page === 0),
    button(ids[2], 'Next', ButtonStyle.Primary, '➡️').setDisabled(view.page === lastPage),
    button(ids[3], 'Last', ButtonStyle.Secondary, '⏭️').setDisabled(view.page === lastPage),
  ), text('-# Page ' + (view.page + 1) + ' of ' + (lastPage + 1) + ' · Snapshot: <t:' + Math.floor(view.createdAt / 1000) + ':f>\n'
    + '-# Open Application History again for new activity. Ordinary chat and uploaded files remain in the private channel.'
    + (workflow?.legacy || !workflow ? '\n-# Actions before this activity log began were not recorded.' : '')));
  return message(components, true);
}
function buildApplicationStatus(content) { return message([text(content)], true); }

module.exports = {
  APPLICATION_VERSION, APPLICATION_PANEL_VERSION, APPLICATION_IDS, APPLICATION_LIMITS, APPLICATION_FIELDS, ROLE_NAMES,
  buildApplicationPanel, buildApplicationModal, buildApplicationSummary, buildApplicationStatus, buildApplicationHistory,
  privateIds, applicationHistoryIds,
};

'use strict';

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, MessageFlags,
  ModalBuilder, SeparatorBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const { icon, emoji, brandedHeader } = require('./community-theme.cjs');

const APPLICATION_VERSION = 'pet-crackers-applications-1';
const APPLICATION_IDS = Object.freeze({
  tester: 'pc:apply:tester', creator: 'pc:apply:creator', mine: 'pc:apply:mine',
  submit: 'pc:apply:submit:', approve: 'pc:apply:approve:', decline: 'pc:apply:decline:',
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
  const total = serialized.reduce((sum, component) => sum + (component.content?.length || 0), 0);
  if (total > 4000) throw new RangeError('Application messages must fit Discord text limits.');
  return { flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
    components: serialized, allowedMentions: { parse: [], repliedUser: false } };
}
function requireNonce(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{24}$/.test(value)) throw new TypeError('Invalid application nonce.');
  return value;
}
function buildApplicationPanel({ emojiIds = {} } = {}) {
  return message([
    brandedHeader('## ' + icon(emojiIds, 'pc_crown', '🌟') + ' Join the Pet Crackers Team',
      'Help shape **Pet Crackers** before launch and beyond. Choose the role that suits you.', 'pc_crown'),
    text('🧪 **Tester**\nTry upcoming features, report clear bugs and share thoughtful feedback. Tell us your Roblox username, devices and availability.\n\n'
      + '🎬 **Content Creator**\nMake original Pet Crackers videos, streams or posts. Share your public profiles, example content and your plans.'),
    new SeparatorBuilder().setDivider(true),
    new ActionRowBuilder().addComponents(
      button(APPLICATION_IDS.tester, 'Apply for Tester', ButtonStyle.Success, emoji(emojiIds, 'pc_potion', '🧪')),
      button(APPLICATION_IDS.creator, 'Apply as Creator', ButtonStyle.Primary, emoji(emojiIds, 'pc_crown', '🎬')),
      button(APPLICATION_IDS.mine, 'My Applications', ButtonStyle.Secondary, emoji(emojiIds, 'pc_scroll', '📂')),
    ),
    text('-# Your form opens a private application channel. One pending application per type. Administrators review applications; approval adds the matching Discord role. Game access and rewards are announced separately.'),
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
function privateIds(id) { return [APPLICATION_IDS.approve + requireNonce(id), APPLICATION_IDS.decline + id]; }
function buildApplicationSummary(record) {
  requireNonce(record.nonce);
  if (!ROLE_NAMES[record.kind] || !/^[0-9]{16,22}$/.test(record.userId)) throw new TypeError('Invalid application.');
  const final = ['approved', 'declined'].includes(record.status);
  const stage = ({ pending: '🕓 Pending review', preparing: '🕓 Preparing application', approving: '⏳ Approval in progress', declining: '⏳ Decision in progress',
    approved: '✅ Approved', declined: '🔒 Declined' })[record.status] || '🕓 Pending review';
  const headings = { username: 'Roblox username', devices: 'Devices', availability: 'Availability', motivation: 'Motivation',
    profiles: 'Public profiles', samples: 'Content examples', plan: 'Content plan' };
  const fields = APPLICATION_FIELDS[record.kind].map(key => '**' + headings[key] + '**\n' + safeText(record.fields[key], APPLICATION_LIMITS[key] * 2)).join('\n\n');
  const parts = [text('## ' + (record.kind === 'tester' ? '🧪 Tester Application' : '🎬 Content Creator Application')),
    text('**Applicant:** <@' + record.userId + '>\n**Status:** ' + stage),
    new SeparatorBuilder().setDivider(true), text(fields)];
  if (final && record.decision) parts.push(new SeparatorBuilder().setDivider(true), text(record.status === 'approved'
    ? '🎉 Your **' + ROLE_NAMES[record.kind] + '** Discord role has been added. Game access, benefits and next steps will be announced separately.'
    : '**Decision reason**\n' + safeText(record.decision.reason, APPLICATION_LIMITS.reason * 2)));
  parts.push(new SeparatorBuilder().setDivider(true), new ActionRowBuilder().addComponents(
    button(APPLICATION_IDS.approve + record.nonce, 'Approve', ButtonStyle.Success, '✅').setDisabled(record.status !== 'pending'),
    button(APPLICATION_IDS.decline + record.nonce, 'Decline', ButtonStyle.Danger, '🔒').setDisabled(record.status !== 'pending'),
  ), text(final ? '-# This application is archived and read-only. Its form remains available here.'
    : '-# Only server administrators can approve or decline. Keep account credentials and personal information out of this channel.'));
  return message(parts);
}
function buildApplicationStatus(content) { return message([text(content)], true); }

module.exports = {
  APPLICATION_VERSION, APPLICATION_IDS, APPLICATION_LIMITS, APPLICATION_FIELDS, ROLE_NAMES,
  buildApplicationPanel, buildApplicationModal, buildApplicationSummary, buildApplicationStatus, privateIds,
};

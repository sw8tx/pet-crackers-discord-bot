'use strict';

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, MessageFlags,
  ModalBuilder, SeparatorBuilder, SeparatorSpacingSize, StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const { icon, emoji, brandedHeader } = require('./community-theme.cjs');

const SUGGESTIONS_VERSION = 'pet-crackers-suggestions-1';
const SUGGESTION_IDS = Object.freeze({
  submit: 'pc:suggest:submit', mine: 'pc:suggest:mine', help: 'pc:suggest:help',
  formPrefix: 'pc:suggest:form:', upPrefix: 'pc:suggest:up:',
  downPrefix: 'pc:suggest:down:', statusPrefix: 'pc:suggest:status:',
});
const SUGGESTION_LIMITS = Object.freeze({ title: 100, idea: 1000, benefit: 500 });
const SUGGESTION_STATUSES = Object.freeze({
  under_review: { label: 'Under Review', emoji: '💭', description: 'Open for community feedback.' },
  planned: { label: 'Planned', emoji: '🗓️', description: 'On the team’s plan. Timing may change.' },
  added: { label: 'Added', emoji: '✅', description: 'The team marked this idea as implemented.' },
  declined: { label: 'Declined', emoji: '🌙', description: 'The team is not moving forward with this idea.' },
});

function safeText(value, maxLength, fallback = 'Not provided.') {
  const source = (typeof value === 'string' ? value : '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '')
    .trim();
  if (!source) return fallback;
  let output = '';
  for (const character of source) {
    let escaped = character;
    if (/[\\`*_{}\[\]()#+.!|>~-]/.test(character)) escaped = '\\' + character;
    else if (character === '@' || character === '<') escaped = character + '\u200B';
    if (output.length + escaped.length > maxLength - 1) return output + '…';
    output += escaped;
  }
  return output;
}
function id(value) { return typeof value === 'string' && /^[0-9]{16,22}$/.test(value); }
function requireNonce(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{24}$/.test(value)) throw new TypeError('Invalid suggestion nonce.');
  return value;
}
function text(value) { return new TextDisplayBuilder().setContent(value); }
function separator() {
  return new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
}
function button(customId, label, style, symbol, disabled = false) {
  return new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style)
    .setEmoji(typeof symbol === 'string' ? { name: symbol } : symbol).setDisabled(disabled);
}
function textLength(components) {
  return components.reduce((total, component) => total + (component.type === 10 ? component.content.length : 0)
    + textLength(component.components || []), 0);
}
function message(components, ephemeral = false) {
  const serialized = components.map(component => component.toJSON());
  if (textLength(serialized) > 4000) throw new RangeError('Suggestion text exceeds Discord’s message limit.');
  return {
    flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
    components: serialized, allowedMentions: { parse: [], repliedUser: false },
  };
}
function buildSuggestionPanel({ emojiIds = {} } = {}) {
  return message([
    brandedHeader('## ' + icon(emojiIds, 'pc_sparkles', '💡') + ' Share a Little Spark',
      'Have an idea for **Pet Crackers**? Help shape the next pets, features and quality-of-life improvements.', 'pc_sparkles'),
    text('📝 **One idea, clearly explained**\nTell us what you would change and why players would enjoy it.\n\n'
      + '🐾 **Make your voice count**\nVote on ideas below. Select the same vote again to remove it.\n\n'
      + '🗓️ **Follow its progress**\nThe team can mark ideas Under Review, Planned, Added or Declined.'),
    separator(),
    new ActionRowBuilder().addComponents(
      button(SUGGESTION_IDS.submit, 'Submit Suggestion', ButtonStyle.Success, emoji(emojiIds, 'pc_sparkles', '💡')),
      button(SUGGESTION_IDS.mine, 'My Suggestions', ButtonStyle.Secondary, emoji(emojiIds, 'pc_scroll', '📂')),
      button(SUGGESTION_IDS.help, 'How It Works', ButtonStyle.Secondary, emoji(emojiIds, 'pc_book', '❔')),
    ),
    text('-# Submissions and your name are public in this channel. One submission every 10 minutes · Up to 3 unresolved ideas.'),
  ]);
}
function input(field, label, description, style, placeholder, required = true) {
  return new LabelBuilder().setLabel(label).setDescription(description).setTextInputComponent(
    new TextInputBuilder().setCustomId(field).setStyle(style).setMaxLength(SUGGESTION_LIMITS[field])
      .setPlaceholder(placeholder).setRequired(required),
  );
}
function buildSuggestionModal({ nonce } = {}) {
  return new ModalBuilder().setCustomId(SUGGESTION_IDS.formPrefix + requireNonce(nonce))
    .setTitle('Share a Public Suggestion').addLabelComponents(
      input('title', 'Give your idea a title', 'Your name and all form fields will be public in the suggestions channel.',
        TextInputStyle.Short, 'Example: A favourite-pets filter'),
      input('idea', 'What is your idea?', 'Describe one specific change. Please leave out private information.',
        TextInputStyle.Paragraph, 'I would love a feature that…'),
      input('benefit', 'Why would players like it? (optional)', 'Explain how your idea would improve the experience.',
        TextInputStyle.Paragraph, 'This would help players because…', false),
    );
}
function suggestionCardIds(nonce) {
  requireNonce(nonce);
  return [SUGGESTION_IDS.upPrefix + nonce, SUGGESTION_IDS.downPrefix + nonce, SUGGESTION_IDS.statusPrefix + nonce];
}
function buildSuggestionCard({ idea } = {}) {
  if (!idea || !id(idea.authorId) || !SUGGESTION_STATUSES[idea.status]) throw new TypeError('Invalid suggestion.');
  const nonce = requireNonce(idea.nonce);
  const status = SUGGESTION_STATUSES[idea.status];
  const closed = !['under_review', 'planned'].includes(idea.status);
  let up = 0;
  let down = 0;
  for (const vote of Object.values(idea.votes || {})) {
    if (vote.choice === 'up') up++;
    if (vote.choice === 'down') down++;
  }
  const components = [
    text('## 💡 ' + safeText(idea.title, 220)),
    text('Suggested by <@' + idea.authorId + '> · **' + status.emoji + ' ' + status.label + '**'),
    text(safeText(idea.idea, 2050)),
  ];
  if (idea.benefit) components.push(text('### 🌱 Why it helps\n' + safeText(idea.benefit, 1020)));
  components.push(separator(), text('**' + up + ' upvotes · ' + down + ' downvotes**\n' + status.description));
  components.push(new ActionRowBuilder().addComponents(
    button(SUGGESTION_IDS.upPrefix + nonce, 'Upvote', ButtonStyle.Success, '👍', closed),
    button(SUGGESTION_IDS.downPrefix + nonce, 'Downvote', ButtonStyle.Secondary, '👎', closed),
  ));
  const select = new StringSelectMenuBuilder().setCustomId(SUGGESTION_IDS.statusPrefix + nonce)
    .setPlaceholder('Team · Update status').setMinValues(1).setMaxValues(1)
    .addOptions(Object.entries(SUGGESTION_STATUSES).map(([value, option]) => new StringSelectMenuOptionBuilder()
      .setLabel(option.label).setValue(value).setEmoji({ name: option.emoji }).setDefault(value === idea.status)));
  components.push(new ActionRowBuilder().addComponents(select));
  components.push(text('-# ' + (closed ? 'Voting is closed.' : 'One vote per member · Select your vote again to remove it.')
    + ' Status changes are for administrators.'
    + (id(idea.statusBy) && Number.isSafeInteger(idea.statusAt)
      ? ' Last updated by <@' + idea.statusBy + '> <t:' + Math.floor(idea.statusAt / 1000) + ':R>.' : '')));
  return message(components);
}
function buildSuggestionHelp() {
  return message([
    text('## 💡 From Idea to Improvement'),
    text('📝 **Submit one idea**\nCheck the channel for similar suggestions first. Your form and your name are public. '
      + 'For a bug or account problem, use the appropriate support channel instead.\n\n'
      + '👍 **Vote thoughtfully**\nYou can upvote or downvote once per idea. Repeating your vote removes it; choosing the other one switches it.\n\n'
      + '💭 **Under Review** — Open for feedback.\n'
      + '🗓️ **Planned** — The team wants to pursue it; dates and details can change.\n'
      + '✅ **Added** — Marked as implemented; voting is closed.\n'
      + '🌙 **Declined** — The team is not moving forward with it; voting is closed.\n\n'
      + '🐾 **Keep it friendly**\nPopular ideas help the team understand interest. Votes do not guarantee a feature or a release date.'),
    text('-# One submission every 10 minutes · Up to 3 ideas Under Review or Planned at a time.'),
  ], true);
}
function suggestionUrl(idea) {
  if (![idea?.guildId, idea?.channelId, idea?.messageId].every(id)) return null;
  return 'https://discord.com/channels/' + idea.guildId + '/' + idea.channelId + '/' + idea.messageId;
}
function buildMySuggestions(ideas = []) {
  const entries = ideas.slice(0, 10).map(idea => {
    const status = SUGGESTION_STATUSES[idea.status];
    const url = suggestionUrl(idea);
    return '**' + safeText(idea.title, 180) + '**\n' + status.emoji + ' ' + status.label
      + (idea.unavailable ? ' · Original message unavailable.' : url ? ' · [View suggestion](' + url + ')' : ' · Waiting to be posted.');
  });
  return message([text('## 📂 My Suggestions'), text(entries.length ? entries.join('\n\n')
    : 'You have not submitted an idea yet. Choose **Submit Suggestion** to share one with the community.')], true);
}
function buildSuggestionStatus({ text: value, idea } = {}) {
  const url = idea && suggestionUrl(idea);
  return message([text(safeText(value, 2500) + (url && !idea.unavailable ? '\n\n[View suggestion](' + url + ')' : ''))], true);
}
function buildSuggestionHistory({ ideas = [], emojiIds = {} } = {}) {
  if (ideas.length > 5) throw new TypeError('Invalid suggestion history page.');
  const entries = ideas.map(idea => {
    if (idea.historyAvailability === 'pending') return '**Publishing is being checked.**\nYour saved suggestion will appear when its original card is confirmed.';
    if (idea.historyAvailability !== 'visible') return '**Original message unavailable.**\nIts removed content is not shown again here.';
    const status = SUGGESTION_STATUSES[idea.status];
    if (!status) throw new TypeError('Invalid saved suggestion status.');
    const url = suggestionUrl(idea);
    const votes = Object.values(idea.votes || {});
    return '**' + safeText(idea.title, 180) + '**\n' + status.emoji + ' ' + status.label
      + ` · ${votes.filter(vote => vote.choice === 'up').length} up · ${votes.filter(vote => vote.choice === 'down').length} down`
      + (id(idea.statusBy) && Number.isSafeInteger(idea.statusAt) ? `\nReviewed by <@${idea.statusBy}> <t:${Math.floor(idea.statusAt / 1000)}:R>` : '')
      + (url ? '\n[Open original suggestion](' + url + ')' : '');
  });
  return message([text('## ' + icon(emojiIds, 'pc_scroll', '📂') + ' My Suggestions'),
    text(entries.length ? entries.join('\n\n') : 'You have not submitted an idea yet. Choose **Submit Suggestion** to share one with the community.'),
    text('-# Only you can see this browser. Use Previous and Next to browse all your saved ideas. Voting and team decisions stay on the original public card.')], true);
}

module.exports = {
  SUGGESTIONS_VERSION, SUGGESTION_IDS, SUGGESTION_LIMITS, SUGGESTION_STATUSES,
  buildSuggestionPanel, buildSuggestionModal, buildSuggestionCard, buildSuggestionHelp,
  buildMySuggestions, buildSuggestionStatus, suggestionCardIds, buildSuggestionHistory,
};

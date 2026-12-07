'use strict';

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, FileBuilder, FileUploadBuilder,
  LabelBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags,
  ModalBuilder, SectionBuilder, SeparatorBuilder, SeparatorSpacingSize,
  TextDisplayBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');

const BUG_REPORT_VERSION = 'pet-crackers-bug-reports-1';
const BUG_REPORT_BANNER_URL = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/bug-reports-v1/banner.webp';
const BUG_REPORT_IDS = Object.freeze({
  report: 'pc:bugs:report',
  mine: 'pc:bugs:mine',
  tips: 'pc:bugs:tips',
  visitGame: 'pc:bugs:visit_game',
  submitPrefix: 'pc:bugs:submit:',
  closePrefix: 'pc:bugs:close:',
});
const BUG_REPORT_FIELD_IDS = Object.freeze({
  title: 'title', happened: 'happened', steps: 'steps', expected: 'expected', files: 'files',
});
const BUG_REPORT_LIMITS = Object.freeze({
  title: 100, happened: 1500, steps: 1000, expected: 500,
  maxFiles: 3, maxTotalBytes: 8 * 1024 * 1024,
});

function isSnowflake(value) { return typeof value === 'string' && /^[0-9]{16,22}$/.test(value); }
function requireNonce(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{24}$/i.test(value)) {
    throw new TypeError('A bug report nonce must contain exactly 24 hexadecimal characters.');
  }
  return value;
}
function text(content) { return new TextDisplayBuilder().setContent(content); }
function separator() {
  return new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
}
function button(customId, label, style, emoji) {
  return new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style).setEmoji({ name: emoji });
}
function textLength(components) {
  return components.reduce((total, component) => total
    + (component.type === 10 ? component.content.length : 0)
    + (Array.isArray(component.components) ? textLength(component.components) : 0), 0);
}
function message(components, ephemeral = false) {
  const serialized = components.map(component => component.toJSON());
  if (textLength(serialized) > 4000) throw new RangeError('Bug report messages must fit within 4000 text characters.');
  return {
    flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
    components: serialized,
    allowedMentions: { parse: [], repliedUser: false },
  };
}

// Escape whole code points before applying the output budget, so a cut never
// leaves a trailing Markdown escape or half of an emoji. Mentions from report
// text cannot masquerade as the trusted opener mention in the ticket footer.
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

function buildBugReportPanel({ channels = {}, emojiIds = {} } = {}) {
  // The runtime uses the saved channel map to choose the posting destination.
  // No Container is used: the panel sits directly on Discord's chat background.
  void channels;
  void emojiIds;
  const heading = new SectionBuilder()
    .addTextDisplayComponents(text('## 🐛 Bug Reports'))
    .setButtonAccessory(button(BUG_REPORT_IDS.visitGame, 'Visit Game', ButtonStyle.Secondary, '🐾'));
  const banner = new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder()
    .setURL(BUG_REPORT_BANNER_URL)
    .setDescription('Pet Crackers bug reports banner'));
  return message([
    heading,
    banner,
    text('Found something that does not work as expected? Help us make **Pet Crackers** better.'),
    text('📝 **Report a Bug** opens a short form for the details and optional files.\n'
      + '🔒 Your report is shared in a **private channel** with the team.\n'
      + '📂 Use **My Report** to return to your active report.'),
    separator(),
    new ActionRowBuilder().addComponents(
      button(BUG_REPORT_IDS.report, 'Report a Bug', ButtonStyle.Success, '🐛'),
      button(BUG_REPORT_IDS.mine, 'My Report', ButtonStyle.Secondary, '📂'),
      button(BUG_REPORT_IDS.tips, 'Reporting Tips', ButtonStyle.Secondary, '💡'),
    ),
    text('-# One active report per member · Up to 3 files, 8 MiB total.'),
  ]);
}

function inputLabel(id, label, description, style, maxLength, placeholder, required = true) {
  const input = new TextInputBuilder().setCustomId(id).setStyle(style)
    .setMaxLength(maxLength).setPlaceholder(placeholder).setRequired(required);
  if (required) input.setMinLength(1);
  return new LabelBuilder().setLabel(label).setDescription(description).setTextInputComponent(input);
}

function buildBugReportModal({ nonce } = {}) {
  return new ModalBuilder()
    .setCustomId(BUG_REPORT_IDS.submitPrefix + requireNonce(nonce))
    .setTitle('Report a Bug')
    .addLabelComponents(
      inputLabel(BUG_REPORT_FIELD_IDS.title, 'Short title', 'Summarize the problem in one sentence.',
        TextInputStyle.Short, BUG_REPORT_LIMITS.title, 'Example: The menu stops responding'),
      inputLabel(BUG_REPORT_FIELD_IDS.happened, 'What happened?', 'Describe the issue, your device, and any error message.',
        TextInputStyle.Paragraph, BUG_REPORT_LIMITS.happened, 'Tell us what went wrong and when you noticed it.'),
      inputLabel(BUG_REPORT_FIELD_IDS.steps, 'How can we reproduce it?', 'List the steps that lead to the issue. Say if it only happened once.',
        TextInputStyle.Paragraph, BUG_REPORT_LIMITS.steps, '1. Open…\n2. Select…\n3. The problem appears…'),
      inputLabel(BUG_REPORT_FIELD_IDS.expected, 'What did you expect? (optional)', 'Explain what should have happened instead.',
        TextInputStyle.Paragraph, BUG_REPORT_LIMITS.expected, 'I expected…', false),
      new LabelBuilder().setLabel('Attachments (optional)')
        .setDescription('Up to 3 screenshots, clips or logs. Maximum 8 MiB total.')
        .setFileUploadComponent(new FileUploadBuilder().setCustomId(BUG_REPORT_FIELD_IDS.files)
          .setRequired(false).setMinValues(0).setMaxValues(BUG_REPORT_LIMITS.maxFiles)),
    );
}

function attachmentComponents(files) {
  if (!Array.isArray(files)) throw new TypeError('Report files must be an array.');
  if (files.length > BUG_REPORT_LIMITS.maxFiles) throw new RangeError('A report can include at most three files.');
  const names = new Set();
  return files.map(file => {
    // The runtime supplies the same stable, sanitized filename when it uploads
    // the bytes. Do not fetch or expose an expiring source CDN URL in content.
    const name = file && file.name;
    if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(name) || names.has(name)) {
      throw new TypeError('Report attachment filenames must be safe and unique.');
    }
    names.add(name);
    return new FileBuilder().setURL('attachment://' + name);
  });
}

function buildBugReportTicket({ report, openerId = report?.openerId, closed = false } = {}) {
  if (!report || typeof report !== 'object') throw new TypeError('A report is required.');
  const nonce = requireNonce(report.nonce);
  if (!isSnowflake(openerId)) throw new TypeError('A valid report opener ID is required.');
  const files = report.files ?? [];
  const details = [
    '**' + safeText(typeof report.title === 'string' ? report.title.replace(/\s+/g, ' ') : '', 180, 'Bug report') + '**',
    '**What happened?**\n' + safeText(report.happened, 1650),
    '**Steps to reproduce**\n' + safeText(report.steps, 1100),
    '**Expected result**\n' + safeText(report.expected, 650, 'Not specified.'),
  ].join('\n\n');
  const components = [
    text(closed ? '## ✅ Bug Report Closed' : '## 🐛 Bug Report'),
    text(details),
  ];
  if (files.length) components.push(separator(), text('### 📎 Attached files'), ...attachmentComponents(files));
  const createdAt = typeof report.createdAt === 'number' ? report.createdAt : Date.parse(report.createdAt);
  const timestamp = Number.isFinite(createdAt) && createdAt > 0
    ? ' · <t:' + Math.floor(createdAt / 1000) + ':f>' : '';
  components.push(
    separator(),
    text((closed ? 'This report is closed. Thank you for helping improve Pet Crackers.'
      : 'The team will review your report here. Add any helpful details in this channel.')
      + '\n-# Reported by <@' + openerId + '>' + timestamp
      + '\n-# Report ID: `' + nonce + '` · Status: ' + (closed ? 'Closed' : 'Open')),
    new ActionRowBuilder().addComponents(
      button(BUG_REPORT_IDS.closePrefix + nonce, closed ? 'Report Closed' : 'Close Report',
        closed ? ButtonStyle.Secondary : ButtonStyle.Danger, '🔒').setDisabled(closed),
    ),
  );
  return message(components);
}

function buildReportingTips() {
  return message([
    text('## 💡 Reporting Tips'),
    text('📝 **One issue per report**\nChoose a clear title and explain what went wrong.\n\n'
      + '🔁 **Show us how to reproduce it**\nList your steps in order. Include your device and any exact error message.\n\n'
      + '📸 **Add useful evidence**\nScreenshots, a short clip or a log can help. Attach up to **3 files**, **8 MiB total**, in the form.\n\n'
      + '🎯 **Tell us what you expected**\nA quick comparison helps the team understand the problem.\n\n'
      + '📂 **Keep updates together**\nUse **My Report** to add more detail to your existing private report.'),
    text('-# Your report is visible to you and the team. Please remove private information from attachments.'),
  ], true);
}

function buildBugReportStatus({ message: status, channelId } = {}) {
  const body = safeText(status, 3500, 'Your report status is unavailable.');
  return message([text(body + (isSnowflake(channelId) ? '\n\n📂 <#' + channelId + '>' : ''))], true);
}

module.exports = {
  BUG_REPORT_VERSION, BUG_REPORT_BANNER_URL, BUG_REPORT_IDS, BUG_REPORT_FIELD_IDS, BUG_REPORT_LIMITS,
  buildBugReportPanel, buildBugReportModal, buildBugReportTicket, buildReportingTips, buildBugReportStatus,
};

'use strict';

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, FileBuilder, FileUploadBuilder,
  LabelBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags,
  ModalBuilder, SectionBuilder, SeparatorBuilder, SeparatorSpacingSize,
  TextDisplayBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const { emoji: themedEmoji } = require('./community-theme.cjs');

const BUG_REPORT_VERSION = 'pet-crackers-bug-reports-1';
// Rendering revisions are independent from the persistent report schema.
const TICKET_UI_VERSION = 'pet-crackers-ticket-ui-2';
const BUG_REPORT_BANNER_URL = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-red-2/bug-reports.webp';
const BUG_REPORT_IDS = Object.freeze({
  report: 'pc:bugs:report',
  mine: 'pc:bugs:mine',
  tips: 'pc:bugs:tips',
  visitGame: 'pc:bugs:visit_game',
  submitPrefix: 'pc:bugs:submit:',
  closePrefix: 'pc:bugs:close:',
  claimPrefix: 'pc:bugs:claim:',
  releasePrefix: 'pc:bugs:release:',
  infoPrefix: 'pc:bugs:info:',
  detailsPrefix: 'pc:bugs:details:',
  downloadPrefix: 'pc:bugs:download:',
  reopenPrefix: 'pc:bugs:reopen:',
  actionSubmitPrefix: 'pc:bugs:action_submit:',
});
const BUG_REPORT_FIELD_IDS = Object.freeze({
  title: 'title', happened: 'happened', steps: 'steps', expected: 'expected', files: 'files', note: 'note',
});
const BUG_REPORT_LIMITS = Object.freeze({
  title: 100, happened: 1500, steps: 1000, expected: 500, note: 1000,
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
  return new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style).setEmoji(typeof emoji === 'string' ? { name: emoji } : emoji);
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
  const heading = new SectionBuilder()
    .addTextDisplayComponents(text('## 🐛 Bug Reports'))
    .setButtonAccessory(button(BUG_REPORT_IDS.visitGame, 'Visit Game', ButtonStyle.Secondary, themedEmoji(emojiIds, 'pc_paw', '🐾')));
  const banner = new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder()
    .setURL(BUG_REPORT_BANNER_URL)
    .setDescription('Pet Crackers bug reports banner'));
  return message([
    heading,
    banner,
    text('Found something that does not work as expected? Help us make **Pet Crackers** better.'),
    text('📝 **Tell us what happened**\nOpen the form, explain the issue and add screenshots, a clip or a log.\n\n'
      + '🔒 **Follow your report privately**\nYour ticket shows its status and who is handling it. Use **Add Details** to answer questions.\n\n'
      + '📂 **Keep everything together**\nReturn with **My Report**, download your report record, or reopen a closed report when needed.'),
    separator(),
    new ActionRowBuilder().addComponents(
      button(BUG_REPORT_IDS.report, 'Report a Bug', ButtonStyle.Success, '🐛'),
      button(BUG_REPORT_IDS.mine, 'My Report', ButtonStyle.Secondary, themedEmoji(emojiIds, 'pc_scroll', '📂')),
      button(BUG_REPORT_IDS.tips, 'Reporting Tips', ButtonStyle.Secondary, themedEmoji(emojiIds, 'pc_book', '💡')),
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

function buildBugReportActionModal({ nonce, action } = {}) {
  const asking = action === 'request_info';
  if (!asking && action !== 'add_details') throw new TypeError('Unknown bug report action.');
  return new ModalBuilder()
    .setCustomId(BUG_REPORT_IDS.actionSubmitPrefix + requireNonce(nonce))
    .setTitle(asking ? 'Request More Information' : 'Add Report Details')
    .addLabelComponents(inputLabel(
      BUG_REPORT_FIELD_IDS.note,
      asking ? 'What information do you need?' : 'What would you like to add?',
      asking ? 'Your question appears in the private report and its record.'
        : 'Answer the team or add new details. This is saved in your report record.',
      TextInputStyle.Paragraph, BUG_REPORT_LIMITS.note,
      asking ? 'Example: Which device were you using, and does it happen every time?'
        : 'Share what changed, answer the question, or describe another useful detail.',
    ));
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

function discordTimestamp(value, style = 'f') {
  const parsed = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(parsed) && parsed > 0 ? '<t:' + Math.floor(parsed / 1000) + ':' + style + '>' : '';
}

function buildBugReportTicket({ report, openerId = report?.openerId, closed = false } = {}) {
  if (!report || typeof report !== 'object') throw new TypeError('A report is required.');
  const nonce = requireNonce(report.nonce);
  if (!isSnowflake(openerId)) throw new TypeError('A valid report opener ID is required.');
  const files = report.files ?? [];
  const workflow = report.workflow || {};
  const isClosed = closed || report.status === 'closed';
  // An explicit closed render is also used while the runtime finishes the
  // durable close transition; it must show the completed archive controls.
  const busy = !closed && ['closing', 'reopening'].includes(report.status);
  const stage = {
    open: '🟢 **Open** · Waiting for review',
    in_review: '🔎 **In Review** · The team is looking into it',
    waiting_on_member: '💬 **Waiting on You** · Use Add Details to reply',
  }[workflow.stage] || '🟢 **Open** · Waiting for review';
  const status = busy ? (report.status === 'closing' ? '🔒 **Closing Report**' : '🔄 **Reopening Report**')
    : isClosed ? '✅ **Closed** · The report is archived' : stage;
  const assigned = isSnowflake(workflow.assigneeId) ? '<@' + workflow.assigneeId + '>' : 'Unassigned';
  const created = discordTimestamp(report.createdAt);
  // Compact previews leave room for triage information. The downloadable report
  // preserves the full original fields and every recorded follow-up.
  const details = [
    '**' + safeText(typeof report.title === 'string' ? report.title.replace(/\s+/g, ' ') : '', 160, 'Bug report') + '**',
    '**What happened?**\n' + safeText(report.happened, 1150),
    '**Steps to reproduce**\n' + safeText(report.steps, 750),
    '**Expected result**\n' + safeText(report.expected, 350, 'Not specified.'),
  ].join('\n\n');
  const components = [
    text(isClosed ? '## ✅ Bug Report Closed' : '## 🐛 Bug Report'),
    text(status + '\n**Assigned to:** ' + assigned + ' · **Reported by:** <@' + openerId + '>'),
  ];
  const note = workflow.lastNote;
  if (note && typeof note.text === 'string' && note.text.trim()) {
    const author = isSnowflake(note.actorId) ? '<@' + note.actorId + '>' : 'Team member';
    const at = discordTimestamp(note.at);
    components.push(separator(), text((note.kind === 'request_info' ? '### 💬 Team question' : '### 📝 Latest details')
      + '\n' + safeText(note.text, 500) + '\n-# ' + author + (at ? ' · ' + at : '')));
  }
  components.push(separator(), text(details));
  if (files.length) components.push(separator(), text('### 📎 Attached files'), ...attachmentComponents(files));
  components.push(
    separator(),
    text(isClosed ? 'Need to continue this issue? **Reopen Report** restores this ticket if you have no other report open.'
      : 'Use **Add Details** for answers and updates. You can close the report when you are done.'),
    new ActionRowBuilder().addComponents(
      button(BUG_REPORT_IDS.detailsPrefix + nonce, 'Add Details', ButtonStyle.Primary, '📝').setDisabled(isClosed || busy),
      button(BUG_REPORT_IDS.downloadPrefix + nonce, 'Download Report', ButtonStyle.Secondary, '📥'),
      button(BUG_REPORT_IDS.closePrefix + nonce, isClosed ? 'Report Closed' : 'Close Report',
        isClosed ? ButtonStyle.Secondary : ButtonStyle.Danger, '🔒').setDisabled(isClosed || busy),
    ),
    text('-# Claim Report and Request Info are available to server administrators.'),
    new ActionRowBuilder().addComponents(
      button(BUG_REPORT_IDS.reopenPrefix + nonce, 'Reopen Report', ButtonStyle.Success, '🔄').setDisabled(!isClosed || busy),
      button((isSnowflake(workflow.assigneeId) ? BUG_REPORT_IDS.releasePrefix : BUG_REPORT_IDS.claimPrefix) + nonce,
        isSnowflake(workflow.assigneeId) ? 'Release Claim' : 'Claim Report',
        isSnowflake(workflow.assigneeId) ? ButtonStyle.Secondary : ButtonStyle.Success, '🙋').setDisabled(isClosed || busy),
      button(BUG_REPORT_IDS.infoPrefix + nonce, 'Request Info', ButtonStyle.Secondary, '💬').setDisabled(isClosed || busy),
    ),
    text('-# Report #' + nonce.slice(0, 8).toUpperCase() + (created ? ' · Created ' + created : '')
      + '\n-# Download Report includes the full form and recorded updates. Messages typed directly in this channel are not included.'),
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
      + '📂 **Follow the same report**\nUse **My Report** to see its status and who is handling it.\n\n'
      + '💬 **Answer with Add Details**\nThe team can request more information. Submit your answer with **Add Details** so it is saved in the report record.\n\n'
      + '📥 **Keep a copy**\n**Download Report** includes your full form and recorded updates. It does not include messages typed directly in the channel.\n\n'
      + '🔄 **Continue a closed issue**\nUse **Reopen Report** inside the archived ticket if you have no other report open.'),
    text('-# Your report is visible to you and the team. Please remove private information from attachments.'),
  ], true);
}

function buildBugReportStatus({ message: status, channelId } = {}) {
  const body = safeText(status, 3500, 'Your report status is unavailable.');
  return message([text(body + (isSnowflake(channelId) ? '\n\n📂 <#' + channelId + '>' : ''))], true);
}

module.exports = {
  BUG_REPORT_VERSION, TICKET_UI_VERSION, BUG_REPORT_BANNER_URL, BUG_REPORT_IDS, BUG_REPORT_FIELD_IDS, BUG_REPORT_LIMITS,
  buildBugReportPanel, buildBugReportModal, buildBugReportActionModal, buildBugReportTicket, buildReportingTips, buildBugReportStatus,
};

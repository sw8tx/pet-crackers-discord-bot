'use strict';

// Offline, self-contained export of the information the ticket system records.
// This module never reads Discord chat, downloads attachments, or serializes
// unknown record properties (which may contain temporary private upload URLs).
const MAX_EXPORT_BYTES = 4 * 1024 * 1024;
const FIELD_LIMITS = { title: 100, happened: 1500, steps: 1000, expected: 500 };
const EVENT_LABELS = Object.freeze({
  opened: 'Report opened', claimed: 'Report claimed', released: 'Claim released',
  request_info: 'More information requested', add_details: 'Details added',
  closed: 'Report closed', reopened: 'Report reopened',
});
const STAGES = Object.freeze({ open: 'Open', in_review: 'In review', waiting_on_member: 'Waiting on member' });
const snowflake = value => typeof value === 'string' && /^[0-9]{16,22}$/.test(value);
const nonce = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function invalid() { return Object.assign(new Error('EXPORT_INVALID'), { code: 'EXPORT_INVALID' }); }

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}
function validDate(value) {
  if (!(value instanceof Date) && typeof value !== 'string' && typeof value !== 'number') throw invalid();
  if (typeof value === 'string' && (value.length > 64 || !value.trim())) throw invalid();
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.getTime() < 0) throw invalid();
  return date;
}
function timestamp(value) {
  const date = validDate(value);
  const label = new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Berlin',
  }).format(date);
  return '<time datetime="' + date.toISOString() + '">' + escapeHTML(label) + '</time>';
}
function readableBytes(value) {
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KiB';
  return (value / (1024 * 1024)).toFixed(2) + ' MiB';
}
function field(label, value, empty = 'Not provided.') {
  return '<section class="field"><h3>' + label + '</h3><div class="user-text" dir="auto">'
    + escapeHTML(value || empty) + '</div></section>';
}

function buildBugReportExport(report, { exportedAt = new Date() } = {}) {
  if (!object(report) || !nonce(report.nonce) ||
      !['guildId', 'channelId', 'messageId', 'openerId'].every(key => snowflake(report[key])) ||
      !['preparing', 'opening', 'open', 'closing', 'closed', 'reopening', 'rejected'].includes(report.status)) throw invalid();
  for (const [key, limit] of Object.entries(FIELD_LIMITS)) {
    if (typeof report[key] !== 'string' || report[key].length > limit ||
        (key !== 'expected' && !report[key].trim())) throw invalid();
  }
  validDate(report.createdAt);
  validDate(exportedAt);
  const workflow = report.workflow;
  if (workflow !== undefined && (!object(workflow) || workflow.schema !== 1 ||
      !Object.hasOwn(STAGES, workflow.stage) ||
      (workflow.assigneeId !== null && !snowflake(workflow.assigneeId)) ||
      !Array.isArray(workflow.history) || workflow.history.length > 500)) throw invalid();
  const history = workflow?.history || [];
  const seen = new Set();
  for (const event of history) {
    if (!object(event) || !nonce(event.id) || seen.has(event.id) ||
        !Object.hasOwn(EVENT_LABELS, event.kind) || !snowflake(event.actorId) ||
        typeof event.text !== 'string' || event.text.length > 1000) throw invalid();
    validDate(event.at);
    seen.add(event.id);
  }
  if (!Array.isArray(report.files) || report.files.length > 3) throw invalid();
  let totalBytes = 0;
  for (const file of report.files) {
    if (!object(file) || !snowflake(file.id) || typeof file.name !== 'string' ||
        !file.name || file.name.length > 120 || !Number.isSafeInteger(file.size) || file.size < 0) throw invalid();
    totalBytes += file.size;
  }
  if (totalBytes > 8 * 1024 * 1024) throw invalid();

  const isClosed = report.status === 'closed';
  const stage = isClosed ? 'closed' : (workflow?.stage || 'open');
  const statusLabel = isClosed ? 'Closed' : report.status === 'closing' ? 'Closing'
    : report.status === 'reopening' ? 'Reopening' : STAGES[stage];
  const shortId = report.nonce.slice(0, 8).toUpperCase();
  const discordUrl = 'https://discord.com/channels/' + report.guildId + '/' + report.channelId + '/' + report.messageId;
  const attachmentList = report.files.length
    ? '<ul class="files">' + report.files.map(file => '<li><span class="file-name user-text" dir="auto">'
      + escapeHTML(file.name) + '</span><span class="muted">' + readableBytes(file.size) + '</span></li>').join('') + '</ul>'
    : '<p class="muted">No files were submitted with the original report.</p>';
  const eventList = history.length
    ? '<ol class="timeline">' + history.map(event => '<li class="event"><div class="event-heading"><strong>'
      + EVENT_LABELS[event.kind] + '</strong>' + timestamp(event.at) + '</div><div class="actor">Discord user '
      + event.actorId + '</div>' + (event.text ? '<div class="event-note user-text" dir="auto">'
      + escapeHTML(event.text) + '</div>' : '') + '</li>').join('') + '</ol>'
    : '<p class="muted">This report has no recorded workflow updates. Earlier actions are not reconstructed.</p>';
  const html = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<meta name="referrer" content="no-referrer">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; script-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; base-uri &#39;none&#39;; form-action &#39;none&#39;">'
    + '<title>Pet Crackers · Report ' + shortId + '</title><style>'
    + '*{box-sizing:border-box}body{margin:0;background:#f4f2f8;color:#292333;font:15px/1.65 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}'
    + 'main{width:min(920px,100%);margin:40px auto;padding:0 20px}.card{background:#fff;border:1px solid #e6e1ee;border-radius:20px;overflow:hidden;box-shadow:0 12px 40px #2c14420a}'
    + 'header{padding:30px 34px 26px;background:#faf8ff;border-bottom:1px solid #e9e3f2}.eyebrow{margin:0 0 8px;color:#7955aa;font-size:12px;font-weight:800;letter-spacing:.14em;text-transform:uppercase}'
    + 'h1{font-size:30px;line-height:1.2;letter-spacing:-.03em;margin:0 0 14px}h2{font-size:19px;line-height:1.3;margin:0 0 18px}h3{font-size:12px;letter-spacing:.05em;text-transform:uppercase;color:#7a6e89;margin:0 0 6px}'
    + '.title{font-size:18px;font-weight:650;margin:0 0 16px}.badge{display:inline-block;padding:4px 11px;border-radius:100px;font-size:12px;font-weight:750;background:#e8f7ed;color:#236644}'
    + '.badge.in_review{background:#eee7fc;color:#6942a5}.badge.waiting_on_member{background:#fff3d3;color:#8c6500}.badge.closed{background:#eae8ef;color:#625b6e}'
    + '.meta{display:grid;grid-template-columns:1fr 1fr;gap:14px 24px;margin-top:22px;font-size:13px}.meta strong{display:block;color:#80748e;font-size:11px;text-transform:uppercase;letter-spacing:.06em;font-weight:700}'
    + '.section{padding:28px 34px;border-bottom:1px solid #eee9f4}.section:last-child{border:0}.field+.field{margin-top:22px}.user-text{white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext}'
    + '.scope{margin:0 0 20px;padding:13px 15px;border-radius:12px;background:#f1eef8;color:#625774;font-size:13px}.muted{color:#81768f;font-size:13px}.files{list-style:none;padding:0;margin:0}'
    + '.files li{display:flex;justify-content:space-between;align-items:baseline;gap:20px;padding:10px 0;border-bottom:1px solid #f0ecf5}.file-name{font-weight:600}.timeline{list-style:none;padding:0;margin:0}'
    + '.event{position:relative;padding:0 0 23px 20px;border-left:2px solid #e6dcef}.event:last-child{padding-bottom:0}.event:before{content:"";position:absolute;left:-5px;top:7px;width:8px;height:8px;border-radius:50%;background:#a177c7}'
    + '.event-heading{display:flex;gap:12px;justify-content:space-between;flex-wrap:wrap;font-size:14px}.event time{color:#8a7f96;font-size:12px}.actor{font-size:11px;color:#8a7f96;margin-top:2px}.event-note{margin-top:9px;padding:12px 14px;background:#f8f6fb;border:1px solid #eee8f5;border-radius:10px}'
    + 'a{color:#7645a9;text-decoration:none}a:hover{text-decoration:underline}.footer{padding:18px 34px;font-size:12px;color:#8a7e96;background:#faf8fc}.footer p{margin:3px 0}code{font:12px ui-monospace,SFMono-Regular,Consolas,monospace;overflow-wrap:anywhere}'
    + '@media(max-width:600px){main{margin:16px auto;padding:0 12px}header,.section{padding:22px}.meta{grid-template-columns:1fr}h1{font-size:25px}.footer{padding:18px 22px}.files li{align-items:flex-start}}'
    + '@media print{body{background:#fff}main{width:100%;margin:0;padding:0}.card{box-shadow:none;border:0}.event,.field{break-inside:avoid}a{color:inherit}.footer{background:none}}'
    + '</style></head><body><main><article class="card"><header><p class="eyebrow">Pet Crackers · Community Support</p>'
    + '<h1>🐛 Bug Report <span class="muted">#' + shortId + '</span></h1><p class="title user-text" dir="auto">'
    + escapeHTML(report.title) + '</p><span class="badge ' + stage + '">' + statusLabel + '</span>'
    + '<div class="meta"><div><strong>Reported by</strong>Discord user ' + report.openerId + '</div>'
    + '<div><strong>Assigned to</strong>' + (workflow?.assigneeId ? 'Discord user ' + workflow.assigneeId : 'Not claimed') + '</div>'
    + '<div><strong>Created</strong>' + timestamp(report.createdAt) + '</div><div><strong>Exported</strong>' + timestamp(exportedAt) + '</div></div></header>'
    + '<section class="section"><p class="scope">This download contains the full submitted form, the original attachment list, and updates recorded through the ticket buttons. Messages typed directly in the channel are not included. Attachment files remain in the private Discord report.</p>'
    + '<h2>Original report</h2>' + field('What happened?', report.happened) + field('Steps to reproduce', report.steps)
    + field('Expected result', report.expected, 'Not specified.') + '</section>'
    + '<section class="section"><h2>📎 Original attachments</h2>' + attachmentList + '<p class="muted"><a href="'
    + discordUrl + '" rel="noreferrer noopener">Open the private report in Discord ↗</a></p></section>'
    + '<section class="section"><h2>Recorded ticket activity</h2>' + eventList + '</section>'
    + '<footer class="footer"><p>Pet Crackers · Ticket record · Times shown in Europe/Berlin.</p>'
    + '<p>Report reference: <code>' + report.nonce + '</code></p></footer></article></main></body></html>\n';
  const attachment = Buffer.from(html, 'utf8');
  if (attachment.length > MAX_EXPORT_BYTES) throw Object.assign(new Error('EXPORT_TOO_LARGE'), { code: 'EXPORT_TOO_LARGE' });
  return { name: 'pet-crackers-report-' + report.nonce.slice(0, 8) + '.html', attachment };
}

module.exports = { buildBugReportExport, MAX_EXPORT_BYTES };

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildBugReportExport, MAX_EXPORT_BYTES } = require('../bot/bug-report-export.cjs');

const NONCE = 'a'.repeat(24);
const WHEN = '2026-12-07T20:00:00.000Z';
const USER = '300000000000000002';
function fixture() {
  return {
    nonce: NONCE, guildId: '100000000000000001', channelId: '200000000000000100',
    messageId: '400000000000000001', openerId: USER, status: 'open', createdAt: WHEN,
    title: 'The menu stops responding', happened: 'The whole original report belongs in this export.',
    steps: 'Open the menu.\nPress Back.', expected: '', files: [],
    workflow: { schema: 1, stage: 'waiting_on_member', assigneeId: '300000000000000003',
      history: [{ id: 'b'.repeat(24), kind: 'request_info', actorId: '300000000000000003', at: WHEN, text: 'Which device were you using?' }] },
  };
}
const escaped = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

test('downloaded HTML preserves full recorded text, escapes hostile content, and excludes private source URLs or executable resources', () => {
  const report = fixture();
  const hostile = '<img src="https://hostile.example/image" onerror="alert(1)"><script>alert(2)</script>&\'';
  report.title = hostile.slice(0, 100);
  report.happened = hostile.repeat(13).slice(0, 1500);
  report.steps = 'A\nB\n' + '<iframe src="javascript:alert(3)"></iframe>';
  report.workflow.history[0].text = hostile;
  report.files = [{ id: '600000000000000001', name: '"><svg onload="alert(4)">.txt', size: 12,
    url: 'https://cdn.discordapp.com/ephemeral-attachments/secret/source.txt?hm=private-upload-signature' }];
  report.internalToken = 'test-secret-that-must-not-be-exported';
  const file = buildBugReportExport(report, { exportedAt: WHEN });
  assert.match(file.name, /^pet-crackers-report-[a-f0-9]{8}\.html$/);
  assert.ok(Buffer.isBuffer(file.attachment));
  const html = file.attachment.toString('utf8');
  for (const value of [report.title, report.happened, report.steps, hostile, report.files[0].name]) {
    assert.ok(html.includes(escaped(value)), 'Preserve the complete value as escaped text.');
  }
  assert.doesNotMatch(html, /<(?:script|img|iframe|svg|object|embed|form|base)\b/i);
  assert.doesNotMatch(html, /url\s*\(|@import/i);
  assert.doesNotMatch(html, /private-upload-signature|test-secret-that-must-not-be-exported/);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /script-src &#39;none&#39;/);
  assert.deepEqual([...html.matchAll(/\shref="([^"]*)"/g)].map(match => match[1]), [
    'https://discord.com/channels/' + report.guildId + '/' + report.channelId + '/' + report.messageId,
  ]);
  assert.match(html, /Messages typed directly in the channel are not included/);
  assert.match(html, /Attachment files remain in the private Discord report/);
  assert.match(html, /Europe\/Berlin/);
  assert.ok(file.attachment.length < MAX_EXPORT_BYTES);
  assert.equal(report.internalToken, 'test-secret-that-must-not-be-exported', 'Export must not mutate the source record.');
});

test('legacy exports remain accurate and maximum-size recorded history stays bounded without silently omitting entries', () => {
  const legacy = fixture();
  delete legacy.workflow;
  const old = buildBugReportExport(legacy, { exportedAt: new Date(WHEN) }).attachment.toString('utf8');
  assert.match(old, /Earlier actions are not reconstructed/);
  assert.match(old, /Not specified/);
  const report = fixture();
  report.workflow.history = Array.from({ length: 500 }, (_, index) => ({
    id: index.toString(16).padStart(24, '0'), kind: 'add_details', actorId: USER, at: WHEN,
    text: '"'.repeat(990) + String(index).padStart(10, '0'),
  }));
  const file = buildBugReportExport(report, { exportedAt: Date.parse(WHEN) });
  const html = file.attachment.toString('utf8');
  assert.equal((html.match(/class="event"/g) || []).length, 500);
  assert.ok(html.includes(escaped(report.workflow.history.at(-1).text)));
  assert.ok(file.attachment.length < MAX_EXPORT_BYTES);
  for (const mutate of [
    value => { value.guildId = '1/../../outside'; },
    value => { value.workflow.history.push({ ...value.workflow.history[0] }); },
    value => { value.workflow.history[0].kind = '__proto__'; },
    value => { value.workflow.history[0].text = 'x'.repeat(1001); },
    value => { value.createdAt = 'invalid date'; },
    value => { value.files = [{ id: '600000000000000001', name: 'large.bin', size: 8 * 1024 * 1024 + 1 }]; },
  ]) {
    const invalid = fixture();
    mutate(invalid);
    assert.throws(() => buildBugReportExport(invalid), error => error.code === 'EXPORT_INVALID');
  }
});

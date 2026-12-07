'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  Client, Collection, ComponentType, ButtonStyle, MessageFlags, MessagePayload,
  ModalBuilder, ModalSubmitInteraction, ModalSubmitFields, createComponentBuilder,
} = require('../bot/node_modules/discord.js');
const {
  buildBugReportPanel, buildBugReportModal, buildBugReportTicket,
  buildBugReportActionModal, buildReportingTips, buildBugReportStatus, BUG_REPORT_VERSION, TICKET_UI_VERSION,
} = require('../bot/bug-report-content.cjs');

const NONCE = 'a'.repeat(24);
const USER_ID = '300000000000000002';

function componentsOf(payload) {
  const found = [];
  function visit(component) {
    found.push(component);
    for (const child of component.components || []) visit(child);
    if (component.accessory) visit(component.accessory);
    if (component.component) visit(component.component);
  }
  for (const component of payload.components || []) visit(component);
  return found;
}
function validateMessage(payload) {
  assert.ok(Number(payload.flags) & MessageFlags.IsComponentsV2);
  assert.equal(payload.content, undefined);
  assert.equal(payload.embeds, undefined);
  assert.deepEqual(payload.allowedMentions.parse, []);
  const all = componentsOf(payload);
  assert.ok(all.length <= 40);
  assert.ok(all.filter(item => item.type === ComponentType.TextDisplay).reduce((sum, item) => sum + item.content.length, 0) <= 4000);
  for (const component of payload.components) createComponentBuilder(component).toJSON();
  const serialized = MessagePayload.create({ client: new Client({ intents: [] }) }, payload).resolveBody().body;
  assert.deepEqual(serialized.components, payload.components);
  return all;
}

test('bug report popup serializes through the real SDK with four text fields and an optional zero-to-three-file upload', () => {
  const modal = buildBugReportModal({ nonce: NONCE }).toJSON();
  assert.deepEqual(new ModalBuilder(modal).toJSON(), modal);
  assert.equal(modal.custom_id, 'pc:bugs:submit:' + NONCE);
  assert.ok(modal.title.length > 0 && modal.title.length <= 45);
  assert.equal(modal.components.length, 5);
  assert.ok(modal.components.every(component => component.type === ComponentType.Label));
  const fields = modal.components.map(label => label.component);
  assert.deepEqual(fields.map(field => field.custom_id), ['title', 'happened', 'steps', 'expected', 'files']);
  assert.deepEqual(fields.slice(0, 4).map(field => field.type), Array(4).fill(ComponentType.TextInput));
  assert.deepEqual(fields.slice(0, 4).map(field => field.max_length), [100, 1500, 1000, 500]);
  assert.ok(fields.slice(0, 3).every(field => field.required === true));
  assert.equal(fields[3].required, false);
  assert.equal(fields[4].type, ComponentType.FileUpload);
  assert.equal(fields[4].required, false);
  assert.equal(fields[4].min_values, 0);
  assert.equal(fields[4].max_values, 3);
});

test('real SDK modal resolution exposes only the selected file as an Attachment and supports an empty optional upload', () => {
  const selected = '600000000000000001';
  const ignored = '600000000000000002';
  const client = new Client({ intents: [] });
  const raw = { type: ComponentType.Label, component: { type: ComponentType.FileUpload, custom_id: 'files', values: [selected] } };
  const resolved = { attachments: {
    [selected]: { id: selected, filename: 'screenshot.png', size: 12, content_type: 'image/png', url: 'https://cdn.discordapp.com/ephemeral-attachments/300000000000000001/' + selected + '/screenshot.png' },
    [ignored]: { id: ignored, filename: 'unselected.txt', size: 8, url: 'https://cdn.discordapp.com/attachments/200000000000000001/' + ignored + '/unselected.txt' },
  } };
  const transformed = ModalSubmitInteraction.transformComponent(raw, resolved, { client, guild: null });
  const files = new ModalSubmitFields([transformed]).getUploadedFiles('files', false);
  assert.ok(files instanceof Collection);
  assert.equal(files.size, 1);
  assert.equal(files.get(selected).name, 'screenshot.png');
  assert.equal(files.get(selected).contentType, 'image/png');
  assert.equal(files.get(selected).size, 12);
  assert.equal(files.has(ignored), false);
  const empty = ModalSubmitInteraction.transformComponent({ ...raw, component: { ...raw.component, values: [] } }, undefined, { client, guild: null });
  assert.equal(new ModalSubmitFields([empty]).getUploadedFiles('files', false), null);
});

test('follow-up forms serialize as native, one-note modals without changing the existing storage version', () => {
  assert.equal(BUG_REPORT_VERSION, 'pet-crackers-bug-reports-1');
  assert.equal(TICKET_UI_VERSION, 'pet-crackers-ticket-ui-2');
  for (const action of ['request_info', 'add_details']) {
    const modal = buildBugReportActionModal({ nonce: NONCE, action }).toJSON();
    assert.deepEqual(new ModalBuilder(modal).toJSON(), modal);
    assert.equal(modal.custom_id, 'pc:bugs:action_submit:' + NONCE);
    assert.equal(modal.components.length, 1);
    const label = modal.components[0];
    assert.equal(label.type, ComponentType.Label);
    assert.equal(label.component.type, ComponentType.TextInput);
    assert.equal(label.component.custom_id, 'note');
    assert.equal(label.component.required, true);
    assert.equal(label.component.min_length, 1);
    assert.equal(label.component.max_length, 1000);
  }
  assert.throws(() => buildBugReportActionModal({ nonce: NONCE, action: 'arbitrary_action' }));
});

test('public report panel and private help/status messages use valid flat V2 components and the four persistent routes', () => {
  const panel = buildBugReportPanel();
  const all = validateMessage(panel);
  assert.ok(panel.components.every(component => component.type !== ComponentType.Container));
  assert.equal(Number(panel.flags) & MessageFlags.Ephemeral, 0);
  const buttons = all.filter(component => component.type === ComponentType.Button);
  assert.deepEqual(buttons.map(button => button.custom_id).sort(), ['pc:bugs:report', 'pc:bugs:mine', 'pc:bugs:tips', 'pc:bugs:visit_game'].sort());
  const visit = all.find(component => component.type === ComponentType.Section).accessory;
  assert.equal(visit.custom_id, 'pc:bugs:visit_game');
  assert.notEqual(visit.style, ButtonStyle.Link);
  assert.equal(visit.url, undefined);
  validateMessage(buildReportingTips());
  validateMessage(buildBugReportStatus({ message: 'Your report is ready.' }));
});

test('maximum-length ticket text stays within Discord limits and exposes reuploaded files with a stable close button', () => {
  const report = {
    nonce: NONCE, openerId: USER_ID, title: '*'.repeat(100), happened: '#'.repeat(1500),
    steps: '_'.repeat(1000), expected: '`'.repeat(500), createdAt: new Date().toISOString(),
    files: [
      { id: '600000000000000001', name: 'report-1.png', contentType: 'image/png', size: 12 },
      { id: '600000000000000002', name: 'report-2.txt', contentType: 'text/plain', size: 8 },
      { id: '600000000000000003', name: 'report-3.mp4', contentType: 'video/mp4', size: 20 },
    ],
    workflow: { schema: 1, stage: 'waiting_on_member', assigneeId: '300000000000000003',
      lastNote: { id: 'b'.repeat(24), kind: 'request_info', actorId: '300000000000000003', at: new Date().toISOString(), text: '_'.repeat(1000) },
      history: [], revision: 1, renderedRevision: 0, uiVersion: TICKET_UI_VERSION },
  };
  for (const closed of [false, true]) {
    const payload = buildBugReportTicket({ report, openerId: USER_ID, closed });
    const all = validateMessage(payload);
    assert.ok(payload.components.every(component => component.type !== ComponentType.Container));
    assert.deepEqual(all.filter(component => component.type === ComponentType.File).map(component => component.file.url), report.files.map(file => 'attachment://' + file.name));
    const close = all.find(component => component.custom_id === 'pc:bugs:close:' + NONCE);
    assert.ok(close);
    assert.equal(Boolean(close.disabled), closed);
    const buttons = all.filter(component => component.type === ComponentType.Button);
    assert.equal(buttons.length, 6);
    assert.equal(Boolean(buttons.find(button => button.custom_id === 'pc:bugs:download:' + NONCE).disabled), false);
    assert.equal(Boolean(buttons.find(button => button.custom_id === 'pc:bugs:reopen:' + NONCE).disabled), !closed);
    for (const route of ['release', 'info', 'details']) {
      assert.equal(Boolean(buttons.find(button => button.custom_id === 'pc:bugs:' + route + ':' + NONCE).disabled), closed);
    }
    assert.equal(buttons.find(button => button.custom_id === 'pc:bugs:release:' + NONCE).label, 'Release Claim');
    const visible = all.filter(component => component.type === ComponentType.TextDisplay).map(component => component.content).join('\n');
    assert.match(visible, /Assigned to/);
    assert.match(visible, closed ? /Closed/ : /Waiting on You/);
    assert.match(visible, /Messages typed directly.*not included/);
  }
  for (const status of ['closing', 'reopening']) {
    const all = validateMessage(buildBugReportTicket({ report: { ...report, status } }));
    const buttons = all.filter(component => component.type === ComponentType.Button);
    assert.ok(buttons.every(button => button.custom_id === 'pc:bugs:download:' + NONCE || button.disabled));
  }
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ComponentType, MessageFlags, createComponentBuilder } = require('../bot/node_modules/discord.js');
const { APPLICATION_FIELDS, APPLICATION_LIMITS, APPLICATION_IDS, buildApplicationModal, buildApplicationSummary,
  buildApplicationHistory, privateIds, applicationHistoryIds } = require('../bot/application-content.cjs');
const { newApplicationWorkflow, appendApplicationEvent } = require('../bot/application-workflow.cjs');
const USER = '300000000000000002'; const ADMIN = '300000000000000004'; const NOW = 1796700000000;
function value(kind = 'tester') {
  return { nonce: 'a'.repeat(24), userId: USER, kind, createdAt: NOW, status: 'pending', decision: null, roleGrantedAt: null,
    fields: Object.fromEntries(APPLICATION_FIELDS[kind].map(key => [key, '@'.repeat(APPLICATION_LIMITS[key])])),
    workflow: newApplicationWorkflow(NOW) };
}
function check(payload, privateReply = false) {
  assert.ok(Number(payload.flags) & MessageFlags.IsComponentsV2);
  assert.equal(!!(Number(payload.flags) & MessageFlags.Ephemeral), privateReply);
  assert.equal(payload.content, undefined); assert.equal(payload.embeds, undefined);
  assert.deepEqual(payload.allowedMentions.parse, []);
  const contents = []; const ids = []; let count = 0;
  const walk = list => {
    for (const component of list) {
      count++; assert.notEqual(component.type, ComponentType.Container);
      if (component.content) contents.push(component.content);
      if (component.custom_id) ids.push(component.custom_id);
      if (component.components) walk(component.components);
      if (component.accessory) walk([component.accessory]);
    }
  };
  for (const component of payload.components) createComponentBuilder(component).toJSON();
  walk(payload.components);
  assert.ok(count <= 40); assert.ok(contents.join('').length <= 4000);
  assert.equal(ids.length, new Set(ids).size);
  return { text: contents.join('\n'), ids };
}

test('application follow-up modals are genuine bounded Label forms using the durable submit route', () => {
  for (const kind of ['request_info', 'add_details']) {
    const modal = buildApplicationModal({ nonce: 'a'.repeat(24), kind }).toJSON();
    assert.equal(modal.custom_id, APPLICATION_IDS.submit + 'a'.repeat(24));
    assert.equal(modal.components.length, 1);
    assert.equal(modal.components[0].type, ComponentType.Label);
    assert.equal(modal.components[0].component.type, ComponentType.TextInput);
    assert.equal(modal.components[0].component.max_length, 1000);
    assert.equal(modal.components[0].component.custom_id, 'note');
    assert.equal(modal.components[0].component.required, true);
  }
});

test('maximum application summaries and full history pages serialize within real Discord V2 limits', () => {
  for (const kind of ['tester', 'creator']) {
    const record = value(kind);
    appendApplicationEvent(record, { id: 'f:' + 'b'.repeat(24), kind: 'request_info', actorId: ADMIN, at: NOW, text: '@'.repeat(1000) });
    const pending = check(buildApplicationSummary(record));
    assert.deepEqual(pending.ids.sort(), privateIds(record.nonce).sort());
    assert.match(pending.text, /Waiting for applicant/); assert.match(pending.text, /Preview/);
    assert.equal(privateIds(record.nonce, { legacy: true }).length, 2);
    record.status = 'declined'; record.decision = { action: 'decline', actorId: ADMIN, at: NOW, reason: '@'.repeat(250) };
    check(buildApplicationSummary(record));
    for (const page of [0, 1, 2]) {
      const history = check(buildApplicationHistory(record, { nonce: 'c'.repeat(24), page, entryCount: 1,
        includeDecision: true, createdAt: NOW }), true);
      assert.deepEqual(history.ids, applicationHistoryIds('c'.repeat(24)));
      assert.match(history.text, /Ordinary chat and uploaded files remain/);
      if (page === 0) {
        assert.ok(history.text.includes('@\u200B'.repeat(APPLICATION_LIMITS[kind === 'tester' ? 'motivation' : 'plan'])));
      }
      if (page === 1) assert.ok(history.text.includes('@\u200B'.repeat(1000)));
    }
  }
});

test('archived applications retain history while disabling new review actions', () => {
  const record = value(); record.status = 'approved'; record.roleGrantedAt = NOW;
  record.decision = { action: 'approve', actorId: ADMIN, at: NOW, reason: '' };
  const summary = buildApplicationSummary(record); const checked = check(summary);
  const controls = summary.components.flatMap(component => component.components || []);
  for (const control of controls) assert.equal(control.disabled, control.custom_id !== APPLICATION_IDS.history + record.nonce);
  assert.match(checked.text, /Game access, benefits and next steps will be announced separately/);
  assert.match(checked.text, /Archived and read-only/);
});

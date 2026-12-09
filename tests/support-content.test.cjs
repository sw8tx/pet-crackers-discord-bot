'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ComponentType, MessageFlags, createComponentBuilder } = require('../bot/node_modules/discord.js');
const { buildSupportPanel, buildSupportActionModal, buildSupportTicket, buildSupportHistory, historyIds, ticketIds, SUPPORT_IDS: IDS } = require('../bot/support-content.cjs');
const { SUPPORT_HISTORY_LIMIT, SUPPORT_NOTE_LIMIT, newSupportWorkflow, appendSupportEvent } = require('../bot/support-workflow.cjs');
const USER_ID = '300000000000000002';
const ADMIN_ID = '300000000000000003';
const TIME = 1796684100000;
function record() {
  return { nonce: 'a'.repeat(24), userId: USER_ID, kind: 'general', createdAt: TIME, status: 'open', assigneeId: ADMIN_ID,
    subject: '#'.repeat(100), details: '@'.repeat(1490) + 'ENDREQUEST', username: '_'.repeat(20), revision: 0,
    workflow: newSupportWorkflow(TIME, { legacy: true }) };
}
function inspect(payload) {
  assert.ok(Number(payload.flags) & MessageFlags.IsComponentsV2); assert.equal(payload.content, undefined);
  assert.equal(payload.embeds, undefined); assert.deepEqual(payload.allowedMentions.parse, []);
  let text = ''; let count = 0; const controls = [];
  function walk(component) {
    count++; if (component.content) text += component.content;
    if (component.custom_id) controls.push(component);
    for (const child of component.components || []) walk(child);
    if (component.accessory) walk(component.accessory);
  }
  for (const component of payload.components) { createComponentBuilder(component).toJSON(); walk(component); }
  assert.ok(text.length <= 4000, String(text.length)); assert.ok(count <= 40);
  return { text, controls };
}
const theme = { emojiIds: { pc_ticket: '9999999999999999999999', pc_book: '9999999999999999999998' } };

test('support follow-up modals use one real Label text field with an explicit bounded private activity description', () => {
  for (const action of ['request_info', 'add_details']) {
    const modal = buildSupportActionModal({ nonce: 'b'.repeat(24), action }).toJSON();
    assert.equal(modal.components.length, 1); const label = modal.components[0];
    assert.equal(label.type, ComponentType.Label); assert.equal(label.component.type, ComponentType.TextInput);
    assert.equal(label.component.custom_id, 'note'); assert.equal(label.component.max_length, SUPPORT_NOTE_LIMIT);
    assert.equal(label.component.min_length, 1); assert.equal(label.component.required, true);
    assert.match(label.description, /private ticket/); assert.match(label.description, /evidence directly/);
    assert.equal(modal.custom_id, IDS.note + 'b'.repeat(24));
  }
  assert.throws(() => buildSupportActionModal({ nonce: 'b'.repeat(24), action: 'capture_chat' }));
});

test('private history shows full escaped original fields and full notes within genuine V2 limits', () => {
  const item = record();
  appendSupportEvent(item, { id: 'f:' + 'c'.repeat(24), kind: 'request_info', actorId: ADMIN_ID, at: TIME,
    text: '<'.repeat(993) + 'ENDNOTE' });
  const view = { nonce: 'd'.repeat(24), page: 0, entryCount: 1, createdAt: TIME };
  const original = inspect(buildSupportHistory(item, view, theme));
  assert.ok(original.text.includes('ENDREQUEST')); assert.equal(original.text.split('@\u200B').length - 1, 1490);
  assert.ok(original.text.includes('Earlier actions')); assert.deepEqual(original.controls.map(control => control.custom_id), historyIds(view.nonce));
  assert.equal(original.controls[0].disabled, true); assert.equal(original.controls[1].disabled, true);
  const update = inspect(buildSupportHistory(item, { ...view, page: 1 }, theme));
  assert.ok(update.text.includes('ENDNOTE')); assert.equal(update.text.split('<\u200B').length - 1, 993);
  assert.equal(update.controls[2].disabled, true); assert.equal(update.controls[3].disabled, true);
  assert.ok(update.controls.every(control => typeof control.label === 'string' && control.label.length > 1));
  assert.ok(Number(buildSupportHistory(item, view).flags) & MessageFlags.Ephemeral);
});

test('support summary exposes all eight labelled controls and preserves closure at activity capacity', () => {
  const item = record();
  for (let number = 1; number < SUPPORT_HISTORY_LIMIT; number++) appendSupportEvent(item, {
    id: 'f:' + number.toString(16).padStart(24, '0'), kind: 'add_details', actorId: USER_ID, at: TIME, text: '*'.repeat(1000),
  });
  const summary = inspect(buildSupportTicket(item, theme));
  assert.deepEqual(new Set(summary.controls.map(control => control.custom_id)), new Set(ticketIds(item.nonce)));
  assert.equal(ticketIds(item.nonce, { legacy: true }).length, 4);
  const find = action => summary.controls.find(control => control.custom_id === IDS[action] + item.nonce);
  assert.equal(find('close').disabled, false); assert.equal(find('history').disabled, false);
  assert.equal(find('details').disabled, true); assert.equal(find('info').disabled, true);
  assert.match(summary.text, /Preview above/); assert.match(summary.text, /activity is full/);
  const closed = inspect(buildSupportTicket({ ...item, status: 'closed' }, theme));
  assert.equal(closed.controls.find(control => control.custom_id === IDS.reopen + item.nonce).disabled, true);
});

test('history builders reject invalid page snapshots instead of serving a different history position', () => {
  const item = record(); const view = { nonce: 'd'.repeat(24), page: 0, entryCount: 0, createdAt: TIME };
  for (const change of [{ page: -1 }, { page: 1 }, { entryCount: 1 }, { entryCount: -1 }, { nonce: 'invalid' }, { createdAt: -1 }]) {
    assert.throws(() => buildSupportHistory(item, { ...view, ...change }));
  }
});

test('public Support Desk keeps all 16 detailed options, three dropdowns and friendly custom icons', () => {
  const panel = buildSupportPanel({ emojiIds: {
    pc_ticket: '900000000000000001', pc_chat: '900000000000000002',
    pc_paw: '900000000000000003', pc_crown: '900000000000000004',
    pc_shield: '900000000000000005',
  } });
  const result = inspect(panel);
  const menus = result.controls.filter(component => component.type === ComponentType.StringSelect);
  assert.deepEqual(menus.map(menu => menu.placeholder), ['Support Options', 'Ingame Options', 'Join the Team']);
  assert.deepEqual(menus.map(menu => menu.options.length), [7, 4, 5]);
  for (const phrase of ['General Support', 'Report Someone', 'Host a Giveaway', 'Giveaway Claim',
    'Helper Application', 'Server Appeal', 'Partnership', 'Game-Breaking Bug',
    'Tradeban Appeal', 'Blacklist Appeal', 'In-Game Help', 'Content Creator',
    'Discord Moderator', 'Ingame Moderator', 'Helper', 'Game Tester']) {
    assert.ok(result.text.includes(phrase), phrase);
  }
  assert.match(result.text, /<:pc_chat:900000000000000002>/);
  assert.match(result.text, /<:pc_shield:900000000000000005>/);
  assert.match(result.text, /<:pc_crown:900000000000000004>/);
  assert.match(result.text, /private ticket/);
  assert.ok(result.text.length > 1200, 'Descriptions stay informative rather than being shortened into vague labels.');
  assert.ok(result.text.length < 4000, 'Discord V2 text budget is respected.');
  assert.ok(result.controls.some(control => control.custom_id === IDS.ai));
  assert.ok(result.controls.some(control => control.custom_id === IDS.mine));
  assert.ok(result.controls.some(control => control.custom_id === IDS.help));
});

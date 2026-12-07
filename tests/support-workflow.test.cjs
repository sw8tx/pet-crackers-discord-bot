'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SUPPORT_HISTORY_LIMIT, SUPPORT_NOTE_LIMIT, SUPPORT_RECORD_MAX_BYTES, SUPPORT_CLOSE_RESERVE_BYTES, newSupportWorkflow, validateSupportWorkflow,
  ensureSupportWorkflow, appendSupportEvent, assertSupportHistoryCapacity, normalizeSupportNote,
  lastSupportNote, assertSupportRecordBudget, assertSupportCloseBudget } = require('../bot/support-workflow.cjs');

const USER_ID = '300000000000000002';
const ADMIN_ID = '300000000000000003';
const TIME = 1796684100000;
const clone = value => JSON.parse(JSON.stringify(value));
const record = () => ({ nonce: 'b'.repeat(24), userId: USER_ID, revision: 0, createdAt: TIME - 60000,
  subject: 'An existing question', details: 'The exact original request remains intact.', username: 'PetTester',
  assigneeId: ADMIN_ID, status: 'open' });
function event(number, kind = 'add_details', actorId = USER_ID, text = 'A recorded update.') {
  const note = ['request_info', 'add_details'].includes(kind);
  return { id: note ? 'f:' + number.toString(16).padStart(24, '0') : 'i:' + (700000000000000000n + BigInt(number)).toString(),
    kind, actorId, at: TIME + number, text: note ? text : '' };
}

test('legacy support records gain an additive empty activity log without fabricating old actions', () => {
  const item = record(); const old = clone(item);
  const value = ensureSupportWorkflow(item, TIME);
  assert.equal(value.legacy, true); assert.deepEqual(value.history, []); assert.equal(value.startedAt, TIME);
  assert.deepEqual(Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'workflow')), old);
  assert.equal(ensureSupportWorkflow(item, TIME + 1000), value);
  assert.equal(value.startedAt, TIME, 'A restart must not move the beginning of recorded activity.');
  assert.equal(newSupportWorkflow(TIME).legacy, false);
});

test('support follow-up state tracks member answers without clearing unanswered questions on staff notes or claims', () => {
  const item = record(); item.workflow = newSupportWorkflow(TIME);
  appendSupportEvent(item, event(1, 'request_info', ADMIN_ID, 'Which device were you using?'));
  assert.equal(item.workflow.stage, 'waiting_on_member');
  appendSupportEvent(item, event(2, 'claimed', ADMIN_ID));
  appendSupportEvent(item, event(3, 'add_details', ADMIN_ID, 'I have asked the team to check.'));
  assert.equal(item.workflow.stage, 'waiting_on_member');
  appendSupportEvent(item, event(4, 'add_details', USER_ID, 'I am using a mobile phone.'));
  assert.equal(item.workflow.stage, 'waiting_on_team'); assert.equal(lastSupportNote(item).text, 'I am using a mobile phone.');
  appendSupportEvent(item, event(5, 'request_info', ADMIN_ID));
  appendSupportEvent(item, event(6, 'closed', USER_ID));
  appendSupportEvent(item, event(7, 'reopened', USER_ID));
  assert.equal(item.workflow.stage, 'waiting_on_team'); assert.equal(item.revision, 7);
  assert.equal(validateSupportWorkflow(item.workflow, USER_ID), item.workflow);
});

test('a saved note is idempotent after a lost form-consumption write while conflicting replays are rejected', () => {
  const item = record(); const first = event(1);
  assert.equal(appendSupportEvent(item, first), true);
  const saved = clone(item);
  assert.equal(appendSupportEvent(item, { ...first, at: TIME + 60000 }), false);
  assert.deepEqual(item, saved);
  for (const change of [{ text: 'Different content' }, { actorId: ADMIN_ID }, { kind: 'request_info' }]) {
    assert.throws(() => appendSupportEvent(item, { ...first, ...change }), { code: 'STATE_INVALID' });
    assert.deepEqual(item, saved);
  }
});

test('the bounded activity log reserves a close slot and never reopens or overwrites a full archive', () => {
  const item = record();
  for (let i = 1; i < SUPPORT_HISTORY_LIMIT - 1; i++) appendSupportEvent(item, event(i));
  appendSupportEvent(item, event(900, 'closed'));
  assert.equal(item.workflow.history.length, SUPPORT_HISTORY_LIMIT - 1);
  const before = clone(item);
  assert.throws(() => assertSupportHistoryCapacity(item, 'reopened'), { code: 'SUPPORT_HISTORY_LIMIT' });
  assert.throws(() => appendSupportEvent(item, event(901, 'add_details')), { code: 'SUPPORT_HISTORY_LIMIT' });
  assert.deepEqual(item, before);

  const open = record();
  for (let i = 1; i < SUPPORT_HISTORY_LIMIT; i++) appendSupportEvent(open, event(i));
  assert.doesNotThrow(() => assertSupportHistoryCapacity(open, 'closed'));
  assert.equal(appendSupportEvent(open, event(999, 'closed')), true);
  assert.equal(open.workflow.history.length, SUPPORT_HISTORY_LIMIT);
  assert.equal(appendSupportEvent(open, { ...event(999, 'closed'), at: TIME + 120000 }), false);
  assert.throws(() => appendSupportEvent(open, event(1000, 'reopened')), { code: 'SUPPORT_HISTORY_LIMIT' });
  assert.equal(open.workflow.history[0].text, 'A recorded update.');
});

test('recorded notes are normalized and malformed histories fail closed without importing arbitrary properties', () => {
  assert.equal(normalizeSupportNote('  Hello\r\nworld\u202E\u0000  '), 'Hello\nworld');
  assert.throws(() => normalizeSupportNote('\u202E  '), { code: 'SUPPORT_FORM_INVALID' });
  assert.throws(() => normalizeSupportNote('x'.repeat(SUPPORT_NOTE_LIMIT + 1)), { code: 'SUPPORT_FORM_INVALID' });
  const item = record(); appendSupportEvent(item, event(1));
  for (const mutate of [
    value => { value.history.push(clone(value.history[0])); },
    value => { value.history[0].attachmentUrl = 'https://example.invalid/private'; },
    value => { value.history[0].text = 'Unnormalized\r\ntext'; },
    value => { value.history[0].actorId = 'invalid'; },
    value => { value.history[0].kind = 'arbitrary_chat_import'; },
    value => { value.stage = 'waiting_on_member'; },
  ]) {
    const changed = clone(item.workflow); mutate(changed);
    assert.throws(() => validateSupportWorkflow(changed, USER_ID), { code: 'STATE_INVALID' });
  }
});

test('the reader budget holds a maximum activity history with multibyte notes and rejects oversized records', () => {
  const item = record(); item.details = '界'.repeat(1500); item.subject = '界'.repeat(100);
  for (let i = 1; i < SUPPORT_HISTORY_LIMIT; i++) appendSupportEvent(item, event(i, 'add_details', USER_ID, '界'.repeat(SUPPORT_NOTE_LIMIT)));
  appendSupportEvent(item, event(999, 'closed'));
  assert.ok(assertSupportRecordBudget(item) < SUPPORT_RECORD_MAX_BYTES);
  assert.deepEqual(validateSupportWorkflow(clone(item.workflow), USER_ID), item.workflow);
  assert.throws(() => assertSupportRecordBudget({ ...item, unexpected: 'x'.repeat(SUPPORT_RECORD_MAX_BYTES) }), { code: 'STATE_INVALID' });
});

test('new notes reject lone UTF-16 surrogates while valid emoji and earlier recorded text remain unchanged', () => {
  for (const text of ['\uD800', '\uDC00', '\uD800\uD800', '\uDC00\uD800', 'A\uD800B', '\uD800'.repeat(SUPPORT_NOTE_LIMIT)]) {
    assert.throws(() => normalizeSupportNote(text), { code: 'SUPPORT_FORM_INVALID' });
    const item = record();
    assert.throws(() => appendSupportEvent(item, event(1, 'add_details', USER_ID, text)), { code: 'STATE_INVALID' });
    assert.equal(item.workflow, undefined);
  }
  const valid = '🐾'.repeat(SUPPORT_NOTE_LIMIT / 2);
  assert.equal(normalizeSupportNote(valid), valid);
  const item = record(); appendSupportEvent(item, event(1, 'add_details', USER_ID, valid));
  assert.equal(item.workflow.history[0].text, valid);
  // The earlier schema accepted these strings. Preserve such saved data;
  // closure is separately guarded by its real serialized byte requirement.
  item.workflow.history[0].text = '\uD800';
  const before = clone(item);
  assert.doesNotThrow(() => validateSupportWorkflow(item.workflow, USER_ID));
  appendSupportEvent(item, event(2, 'closed'));
  assert.deepEqual(item.workflow.history[0], before.workflow.history[0]);
});

test('closure preflight projects the full event without mutation and reserves final-write byte headroom', () => {
  const item = record();
  item.lastActorId = USER_ID; item.lastActionId = '700000000000000999'; item.revision = 8;
  const before = clone(item);
  assert.ok(assertSupportCloseBudget(item, TIME) > assertSupportRecordBudget(item));
  assert.deepEqual(item, before, 'Even a legacy record must not gain workflow fields during preflight.');

  const bounded = clone(item); bounded.extra = '';
  const available = SUPPORT_RECORD_MAX_BYTES - SUPPORT_CLOSE_RESERVE_BYTES - assertSupportCloseBudget(bounded, TIME);
  bounded.extra = 'x'.repeat(available);
  assert.equal(assertSupportCloseBudget(bounded, TIME), SUPPORT_RECORD_MAX_BYTES - SUPPORT_CLOSE_RESERVE_BYTES);
  const tooLarge = { ...bounded, extra: bounded.extra + 'x' }; const saved = clone(tooLarge);
  assert.ok(assertSupportRecordBudget(tooLarge) < SUPPORT_RECORD_MAX_BYTES, 'The starting record still fits.');
  assert.throws(() => assertSupportCloseBudget(tooLarge, TIME), { code: 'SUPPORT_RECORD_CAPACITY' });
  assert.deepEqual(tooLarge, saved);

  const completed = clone(item); appendSupportEvent(completed, event(999, 'closed'));
  const committed = clone(completed);
  assert.doesNotThrow(() => assertSupportCloseBudget(completed, TIME + 60000));
  assert.deepEqual(completed, committed, 'Recovery must neither duplicate nor retime an already saved close event.');
});

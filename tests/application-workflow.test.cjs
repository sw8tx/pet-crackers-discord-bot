'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  APPLICATION_HISTORY_LIMIT, APPLICATION_RECORD_MAX_BYTES, newApplicationWorkflow, validateApplicationWorkflow,
  ensureApplicationWorkflow, normalizeApplicationNote, appendApplicationEvent, lastApplicationNote,
  assertApplicationRecordBudget, assertApplicationDecisionBudget,
} = require('../bot/application-workflow.cjs');
const APPLICANT = '300000000000000002';
const ADMIN = '300000000000000004';
const OTHER = '300000000000000005';
const NOW = 1796700000000;
const record = () => ({ nonce: 'a'.repeat(24), userId: APPLICANT, kind: 'tester', status: 'pending',
  fields: { username: 'PreservedName', devices: 'PC', availability: '3 hours a week', motivation: 'Original request' },
  decision: null, roleGrantedAt: null });
const event = (id, kind, actorId = ADMIN, text = '') => ({ id: (['request_info', 'add_details'].includes(kind) ? 'f:' : 'i:') + id,
  kind, actorId, at: NOW, text });

test('legacy applications gain additive review metadata without fabricated notes, assignment or decisions', () => {
  const value = record(); const original = structuredClone(value);
  const workflow = ensureApplicationWorkflow(value, NOW);
  assert.equal(workflow.legacy, true); assert.equal(workflow.stage, 'waiting_on_team'); assert.equal(workflow.assigneeId, null);
  assert.deepEqual(workflow.history, []); assert.equal(value.decision, null);
  assert.deepEqual({ ...value, workflow: undefined }, { ...original, workflow: undefined });
  assert.strictEqual(ensureApplicationWorkflow(value, NOW + 1000), workflow);
  assert.equal(newApplicationWorkflow(NOW).legacy, false);
});

test('application questions, applicant updates and assignment keep exact independent waiting and ownership states', () => {
  const value = record();
  appendApplicationEvent(value, event('7'.repeat(18), 'claimed'));
  appendApplicationEvent(value, event('1'.repeat(24), 'request_info', ADMIN, 'Which device can you use?'));
  appendApplicationEvent(value, event('2'.repeat(24), 'add_details', ADMIN, 'Team note does not answer the question.'));
  assert.equal(value.workflow.stage, 'waiting_on_applicant');
  assert.equal(value.workflow.assigneeId, ADMIN);
  assert.throws(() => appendApplicationEvent(value, event('8'.repeat(18), 'released', OTHER)), { code: 'STATE_INVALID' });
  appendApplicationEvent(value, event('3'.repeat(24), 'add_details', APPLICANT, 'Windows and Android.'));
  assert.equal(value.workflow.stage, 'waiting_on_team');
  appendApplicationEvent(value, event('8'.repeat(18), 'released'));
  assert.equal(value.workflow.assigneeId, null); assert.equal(value.workflow.stage, 'waiting_on_team');
  assert.equal(lastApplicationNote(value).text, 'Windows and Android.');
  assert.equal(validateApplicationWorkflow(value.workflow, APPLICANT), value.workflow);
});

test('saved form nonces deduplicate follow-ups after response loss without accepting changed replay contents', () => {
  const value = record(); const saved = event('1'.repeat(24), 'add_details', APPLICANT, 'Saved once.');
  assert.equal(appendApplicationEvent(value, saved), true);
  assert.equal(appendApplicationEvent(value, { ...saved, at: NOW + 1000 }), false);
  assert.equal(value.workflow.history[0].at, NOW); assert.equal(value.workflow.revision, 1);
  for (const changes of [{ actorId: ADMIN }, { text: 'Changed content.' }, { kind: 'request_info' }]) {
    assert.throws(() => appendApplicationEvent(value, { ...saved, ...changes }), { code: 'STATE_INVALID' });
  }
});

test('bounded application activity retains all entries and still reserves a complete final decision', () => {
  const value = record();
  for (let i = 0; i < APPLICATION_HISTORY_LIMIT; i++) {
    appendApplicationEvent(value, event(i.toString(16).padStart(24, '0'), 'add_details', APPLICANT, '界'.repeat(1000)));
  }
  assert.equal(value.workflow.history.length, APPLICATION_HISTORY_LIMIT);
  assert.doesNotThrow(() => assertApplicationDecisionBudget(value));
  assert.doesNotThrow(() => assertApplicationRecordBudget(value));
  const before = structuredClone(value);
  assert.throws(() => appendApplicationEvent(value, event('f'.repeat(24), 'request_info', ADMIN, 'One more.')), { code: 'APPLICATION_HISTORY_LIMIT' });
  assert.deepEqual(value, before);
});

test('oversized additive metadata cannot consume the reserved decision bytes and refusal leaves the record intact', () => {
  const value = record(); value.retainedMetadata = 'x'.repeat(APPLICATION_RECORD_MAX_BYTES - 2500);
  assertApplicationRecordBudget(value); const before = structuredClone(value);
  assert.throws(() => appendApplicationEvent(value, event('1'.repeat(24), 'add_details', APPLICANT, 'New details.')),
    { code: 'APPLICATION_RECORD_CAPACITY' });
  assert.deepEqual(value, before);
  value.retainedMetadata = 'x'.repeat(APPLICATION_RECORD_MAX_BYTES);
  assert.throws(() => assertApplicationRecordBudget(value), { code: 'APPLICATION_RECORD_CAPACITY' });
});

test('application note validation accepts real Unicode and rejects empty, overlong or malformed input', () => {
  assert.equal(normalizeApplicationNote('  Hello\r\nworld 🐾\u202e  '), 'Hello\nworld 🐾');
  for (const value of [' ', '\u202e', '\ud800', '\udfff', 'x'.repeat(1001), null]) {
    assert.throws(() => normalizeApplicationNote(value), { code: 'FORM_INVALID' });
  }
});

test('corrupt application workflow metadata cannot invent assignment, erase questions or relabel recorded events', () => {
  const value = record(); appendApplicationEvent(value, event('1'.repeat(24), 'request_info', ADMIN, 'A saved question.'));
  for (const change of [item => { item.stage = 'waiting_on_team'; }, item => { item.assigneeId = ADMIN; },
    item => { item.history.push(structuredClone(item.history[0])); item.revision++; }, item => { item.history[0].unknown = 'private'; },
    item => { item.renderedRevision = 2; }, item => { item.revision = 5; }, item => { item.lastActionId = 'bad'; }]) {
    const bad = structuredClone(value.workflow); change(bad);
    assert.throws(() => validateApplicationWorkflow(bad, APPLICANT), { code: 'STATE_INVALID' });
  }
});

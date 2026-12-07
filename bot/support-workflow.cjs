'use strict';

// Pure support-record logic. Discord access, private ownership and current
// administrator checks remain the responsibility of support-desk.cjs.
const SUPPORT_TICKET_UI_VERSION = 'pet-crackers-support-ticket-2';
const SUPPORT_HISTORY_LIMIT = 100;
const SUPPORT_NOTE_LIMIT = 1000;
const SUPPORT_RECORD_MAX_BYTES = 512 * 1024;
const SUPPORT_CLOSE_RESERVE_BYTES = 1024;
const NOTE_KINDS = new Set(['request_info', 'add_details']);
const EVENT_KINDS = new Set(['claimed', 'released', 'request_info', 'add_details', 'closed', 'reopened']);
const STAGES = new Set(['waiting_on_team', 'waiting_on_member']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const snowflake = value => typeof value === 'string' && /^[0-9]{16,22}$/.test(value);
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
const problem = code => Object.assign(new Error(code), { code });
const unsafeCharacters = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;

function cleanSupportNote(value) {
  if (typeof value !== 'string' || value.length > SUPPORT_NOTE_LIMIT) throw problem('SUPPORT_FORM_INVALID');
  const cleaned = value.replace(/\r\n?/g, '\n').replace(unsafeCharacters, '').trim();
  if (!cleaned) throw problem('SUPPORT_FORM_INVALID');
  return cleaned;
}
function normalizeSupportNote(value) {
  // JSON encodes an unpaired UTF-16 surrogate as six ASCII bytes. Reject new
  // ill-formed notes instead of defeating the bounded history's byte budget.
  if (typeof value !== 'string' || !value.isWellFormed()) throw problem('SUPPORT_FORM_INVALID');
  return cleanSupportNote(value);
}
function validateEvent(event, newEvent = false) {
  if (!object(event) || Object.keys(event).sort().join(',') !== 'actorId,at,id,kind,text' || !EVENT_KINDS.has(event.kind) ||
      !snowflake(event.actorId) || !timestamp(event.at) || typeof event.text !== 'string' || event.text.length > SUPPORT_NOTE_LIMIT ||
      typeof event.id !== 'string' || !(NOTE_KINDS.has(event.kind) ? /^f:[a-f0-9]{24}$/ : /^i:[0-9]{16,22}$/).test(event.id)) throw problem('STATE_INVALID');
  if (NOTE_KINDS.has(event.kind)) {
    let normalized;
    // Earlier accepted records remain readable without rewriting their text.
    // Every new append still passes the stricter well-formed-input boundary.
    try { normalized = (newEvent ? normalizeSupportNote : cleanSupportNote)(event.text); } catch { throw problem('STATE_INVALID'); }
    if (normalized !== event.text) throw problem('STATE_INVALID');
  } else if (event.text !== '') throw problem('STATE_INVALID');
  return event;
}
function nextStage(stage, event, openerId) {
  if (event.kind === 'request_info') return 'waiting_on_member';
  if (event.kind === 'reopened' || (event.kind === 'add_details' && event.actorId === openerId)) return 'waiting_on_team';
  return stage;
}
function newSupportWorkflow(startedAt, { legacy = false } = {}) {
  if (!timestamp(startedAt) || typeof legacy !== 'boolean') throw problem('STATE_INVALID');
  return { schema: 1, startedAt, legacy, stage: 'waiting_on_team', history: [], uiVersion: null };
}
function validateSupportWorkflow(value, openerId) {
  if (!snowflake(openerId) || !object(value) || value.schema !== 1 || !timestamp(value.startedAt) || typeof value.legacy !== 'boolean' ||
      !STAGES.has(value.stage) || !Array.isArray(value.history) || value.history.length > SUPPORT_HISTORY_LIMIT ||
      (value.uiVersion !== null && (typeof value.uiVersion !== 'string' || !value.uiVersion.length || value.uiVersion.length > 80))) throw problem('STATE_INVALID');
  const ids = new Set();
  let stage = 'waiting_on_team';
  for (const event of value.history) {
    validateEvent(event);
    if (ids.has(event.id)) throw problem('STATE_INVALID');
    ids.add(event.id);
    stage = nextStage(stage, event, openerId);
  }
  if (stage !== value.stage) throw problem('STATE_INVALID');
  return value;
}
function ensureSupportWorkflow(record, at) {
  if (!object(record) || !snowflake(record.userId)) throw problem('STATE_INVALID');
  if (record.workflow === undefined) record.workflow = newSupportWorkflow(at, { legacy: true });
  return validateSupportWorkflow(record.workflow, record.userId);
}
function assertSupportHistoryCapacity(record, kind) {
  if (!EVENT_KINDS.has(kind) || !object(record) || !snowflake(record.userId)) throw problem('STATE_INVALID');
  const length = record.workflow === undefined ? 0 : validateSupportWorkflow(record.workflow, record.userId).history.length;
  // Every open ticket retains space for its eventual close. A closed ticket at
  // capacity cannot be reopened into a state that cannot be archived again.
  if (length >= (kind === 'closed' ? SUPPORT_HISTORY_LIMIT : SUPPORT_HISTORY_LIMIT - 1)) throw problem('SUPPORT_HISTORY_LIMIT');
}
function appendSupportEvent(record, event) {
  validateEvent(event, true);
  if (!object(record) || !snowflake(record.userId) || !Number.isSafeInteger(record.revision) || record.revision < 0 ||
      record.revision >= Number.MAX_SAFE_INTEGER) throw problem('STATE_INVALID');
  const value = record.workflow === undefined ? newSupportWorkflow(event.at, { legacy: true }) : validateSupportWorkflow(record.workflow, record.userId);
  const prior = value.history.find(entry => entry.id === event.id);
  if (prior) {
    // The first committed event owns its timestamp. A retry may happen later,
    // but changing its actor, action or text is never an idempotent retry.
    if (prior.kind !== event.kind || prior.actorId !== event.actorId || prior.text !== event.text) throw problem('STATE_INVALID');
    return false;
  }
  assertSupportHistoryCapacity(record, event.kind);
  value.history.push({ id: event.id, kind: event.kind, actorId: event.actorId, at: event.at, text: event.text });
  value.stage = nextStage(value.stage, event, record.userId);
  record.workflow = value;
  record.revision++;
  return true;
}
function lastSupportNote(record) {
  if (!record?.workflow) return null;
  return validateSupportWorkflow(record.workflow, record.userId).history.findLast(event => NOTE_KINDS.has(event.kind)) || null;
}
function assertSupportRecordBudget(record) {
  let bytes;
  try { bytes = Buffer.byteLength(JSON.stringify(record, null, 2) + '\n'); }
  catch { throw problem('STATE_INVALID'); }
  if (bytes > SUPPORT_RECORD_MAX_BYTES) throw problem('STATE_INVALID');
  return bytes;
}
function assertSupportCloseBudget(record, at) {
  if (!object(record) || !timestamp(at)) throw problem('STATE_INVALID');
  let final;
  try { final = JSON.parse(JSON.stringify(record)); }
  catch { throw problem('STATE_INVALID'); }
  const workflow = ensureSupportWorkflow(final, at);
  if (final.lastActorId && final.lastActionId) {
    appendSupportEvent(final, { id: 'i:' + final.lastActionId, kind: 'closed', actorId: final.lastActorId, at, text: '' });
  }
  final.status = 'closed';
  workflow.uiVersion = SUPPORT_TICKET_UI_VERSION;
  final.renderedRevision = final.revision;
  const bytes = Buffer.byteLength(JSON.stringify(final, null, 2) + '\n');
  // Cover larger completion timestamps/revision digits and intermediate
  // status fields. This is only a projection: never record a close early.
  if (bytes > SUPPORT_RECORD_MAX_BYTES - SUPPORT_CLOSE_RESERVE_BYTES) throw problem('SUPPORT_RECORD_CAPACITY');
  return bytes;
}

module.exports = { SUPPORT_TICKET_UI_VERSION, SUPPORT_HISTORY_LIMIT, SUPPORT_NOTE_LIMIT, SUPPORT_RECORD_MAX_BYTES, SUPPORT_CLOSE_RESERVE_BYTES,
  normalizeSupportNote, newSupportWorkflow, validateSupportWorkflow, ensureSupportWorkflow,
  assertSupportHistoryCapacity, appendSupportEvent, lastSupportNote, assertSupportRecordBudget, assertSupportCloseBudget };

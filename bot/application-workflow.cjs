'use strict';

// Pure additive review activity. Discord ownership, privacy and current
// administrator checks remain in applications.cjs.
const APPLICATION_TICKET_UI_VERSION = 'pet-crackers-application-ticket-2';
const APPLICATION_HISTORY_LIMIT = 100;
const APPLICATION_NOTE_LIMIT = 1000;
const APPLICATION_RECORD_MAX_BYTES = 512 * 1024;
const APPLICATION_DECISION_RESERVE_BYTES = 2048;
const NOTE_KINDS = new Set(['request_info', 'add_details']);
const EVENT_KINDS = new Set(['claimed', 'released', ...NOTE_KINDS]);
const STAGES = new Set(['waiting_on_team', 'waiting_on_applicant']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const snowflake = value => typeof value === 'string' && /^[0-9]{16,22}$/.test(value);
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
const problem = code => Object.assign(new Error(code), { code });
const unsafeCharacters = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;

function normalizeApplicationNote(value) {
  if (typeof value !== 'string' || value.length > APPLICATION_NOTE_LIMIT || !value.isWellFormed()) throw problem('FORM_INVALID');
  const cleaned = value.replace(/\r\n?/g, '\n').replace(unsafeCharacters, '').trim();
  if (!cleaned) throw problem('FORM_INVALID');
  return cleaned;
}
function validateEvent(event) {
  if (!object(event) || Object.keys(event).sort().join(',') !== 'actorId,at,id,kind,text' || !EVENT_KINDS.has(event.kind) ||
      !snowflake(event.actorId) || !timestamp(event.at) || typeof event.text !== 'string' ||
      typeof event.id !== 'string' || !(NOTE_KINDS.has(event.kind) ? /^f:[a-f0-9]{24}$/ : /^i:[0-9]{16,22}$/).test(event.id)) throw problem('STATE_INVALID');
  if (NOTE_KINDS.has(event.kind)) {
    let normalized;
    try { normalized = normalizeApplicationNote(event.text); } catch { throw problem('STATE_INVALID'); }
    if (normalized !== event.text) throw problem('STATE_INVALID');
  } else if (event.text !== '') throw problem('STATE_INVALID');
  return event;
}
function nextReviewState(state, event, applicantId) {
  const result = { ...state };
  if (event.kind === 'claimed') {
    if (state.assigneeId !== null) throw problem('STATE_INVALID');
    result.assigneeId = event.actorId;
  } else if (event.kind === 'released') {
    if (state.assigneeId !== event.actorId) throw problem('STATE_INVALID');
    result.assigneeId = null;
  } else if (event.kind === 'request_info') result.stage = 'waiting_on_applicant';
  else if (event.kind === 'add_details' && event.actorId === applicantId) result.stage = 'waiting_on_team';
  return result;
}
function newApplicationWorkflow(startedAt, { legacy = false } = {}) {
  if (!timestamp(startedAt) || typeof legacy !== 'boolean') throw problem('STATE_INVALID');
  return { schema: 1, startedAt, legacy, stage: 'waiting_on_team', assigneeId: null,
    history: [], revision: 0, renderedRevision: -1, uiVersion: null, lastActionId: null };
}
function validateApplicationWorkflow(value, applicantId) {
  if (!snowflake(applicantId) || !object(value) || value.schema !== 1 || !timestamp(value.startedAt) || typeof value.legacy !== 'boolean' ||
      !STAGES.has(value.stage) || (value.assigneeId !== null && !snowflake(value.assigneeId)) ||
      !Array.isArray(value.history) || value.history.length > APPLICATION_HISTORY_LIMIT ||
      value.revision !== value.history.length || !Number.isSafeInteger(value.renderedRevision) || value.renderedRevision < -1 || value.renderedRevision > value.revision ||
      (value.uiVersion !== null && (typeof value.uiVersion !== 'string' || !value.uiVersion.length || value.uiVersion.length > 80)) ||
      (value.lastActionId !== null && !snowflake(value.lastActionId))) throw problem('STATE_INVALID');
  const ids = new Set();
  let state = { stage: 'waiting_on_team', assigneeId: null };
  for (const event of value.history) {
    validateEvent(event);
    if (ids.has(event.id)) throw problem('STATE_INVALID');
    ids.add(event.id);
    state = nextReviewState(state, event, applicantId);
  }
  if (state.stage !== value.stage || state.assigneeId !== value.assigneeId) throw problem('STATE_INVALID');
  return value;
}
function ensureApplicationWorkflow(record, at) {
  if (!object(record) || !snowflake(record.userId)) throw problem('STATE_INVALID');
  if (record.workflow === undefined) record.workflow = newApplicationWorkflow(at, { legacy: true });
  return validateApplicationWorkflow(record.workflow, record.userId);
}
function assertApplicationRecordBudget(record, reserve = 0) {
  if (!Number.isSafeInteger(reserve) || reserve < 0 ||
      Buffer.byteLength(JSON.stringify(record, null, 2) + '\n', 'utf8') + reserve > APPLICATION_RECORD_MAX_BYTES) throw problem('APPLICATION_RECORD_CAPACITY');
}
function assertApplicationDecisionBudget(record) {
  // The actual final decision is stored separately from activity. Even a full
  // history must remain approvable/declinable without dropping accepted notes.
  // Lone UTF-16 code units account for the most expensive legacy reason text.
  const projected = { ...record, status: 'declined',
    decision: { action: 'decline', actorId: '9'.repeat(22), at: 8640000000000000, reason: '\ud800'.repeat(250) },
    roleGrantedAt: 8640000000000000 };
  if (record.workflow) projected.workflow = { ...record.workflow, renderedRevision: record.workflow.revision,
    uiVersion: APPLICATION_TICKET_UI_VERSION, lastActionId: '9'.repeat(22) };
  assertApplicationRecordBudget(projected, APPLICATION_DECISION_RESERVE_BYTES);
}
function appendApplicationEvent(record, event) {
  validateEvent(event);
  if (!object(record) || !snowflake(record.userId)) throw problem('STATE_INVALID');
  const workflow = record.workflow === undefined ? newApplicationWorkflow(event.at, { legacy: true })
    : validateApplicationWorkflow(record.workflow, record.userId);
  const prior = workflow.history.find(item => item.id === event.id);
  if (prior) {
    if (prior.kind !== event.kind || prior.actorId !== event.actorId || prior.text !== event.text) throw problem('STATE_INVALID');
    return false;
  }
  if (workflow.history.length >= APPLICATION_HISTORY_LIMIT) throw problem('APPLICATION_HISTORY_LIMIT');
  const state = nextReviewState(workflow, event, record.userId);
  const next = { ...workflow, stage: state.stage, assigneeId: state.assigneeId,
    revision: workflow.revision + 1, history: [...workflow.history, { ...event }] };
  validateApplicationWorkflow(next, record.userId);
  assertApplicationDecisionBudget({ ...record, workflow: next });
  record.workflow = next;
  return true;
}
function lastApplicationNote(record) {
  if (!record?.workflow) return null;
  const value = validateApplicationWorkflow(record.workflow, record.userId);
  for (let index = value.history.length - 1; index >= 0; index--) {
    if (NOTE_KINDS.has(value.history[index].kind)) return value.history[index];
  }
  return null;
}

module.exports = {
  APPLICATION_TICKET_UI_VERSION, APPLICATION_HISTORY_LIMIT, APPLICATION_NOTE_LIMIT,
  APPLICATION_RECORD_MAX_BYTES, APPLICATION_DECISION_RESERVE_BYTES,
  newApplicationWorkflow, validateApplicationWorkflow, ensureApplicationWorkflow,
  normalizeApplicationNote, appendApplicationEvent, lastApplicationNote,
  assertApplicationRecordBudget, assertApplicationDecisionBudget,
};

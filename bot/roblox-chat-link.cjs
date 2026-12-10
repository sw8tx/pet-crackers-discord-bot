'use strict';

// Discord issues a private one-time code. The published Roblox *server*
// observes TextChatCommand.Triggered and authenticates to this bridge.
// The Roblox client can supply a code, but can never supply an authoritative
// userId, verification outcome or VIP ownership claim.
const crypto = require('node:crypto');

const CHAT_CODE_TTL_MS = 15 * 60_000;
const CHAT_CODE_BYTES = 10; // 80 unpredictable bits, 20 mobile-friendly hex chars.
const CHAT_CODE = /^[A-F0-9]{20}$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROBLOX_ID = /^[1-9][0-9]{0,14}$/;
const USERNAME = /^[A-Za-z0-9_]{3,20}$/;
const CLOCK_TOLERANCE_MS = 30 * 60_000;
const RECEIPT_TTL_MS = 24 * 60 * 60_000;

function failure(code) { return Object.assign(new Error(code), { code }); }
function hash(value) { return crypto.createHash('sha256').update(value, 'utf8').digest('hex'); }
function transact(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* Preserve original failure. */ }
    throw error;
  }
}
function normalizeRobloxId(value) {
  const id = typeof value === 'string' ? value : Number.isSafeInteger(value) ? String(value) : '';
  return ROBLOX_ID.test(id) && Number.isSafeInteger(Number(id)) ? id : null;
}
function normalizeUniverse(value) {
  return typeof value === 'string' && /^[1-9][0-9]{0,15}$/.test(value) && Number.isSafeInteger(Number(value))
    ? value : Number.isSafeInteger(value) && value > 0 ? String(value) : null;
}
function installChatSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_link_codes (
      discord_user_id TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chat_link_receipts (
      event_id TEXT PRIMARY KEY,
      request_hash TEXT NOT NULL,
      roblox_user_id TEXT NOT NULL,
      discord_user_id TEXT NOT NULL,
      received_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS chat_link_codes_expiry ON chat_link_codes(expires_at);
    CREATE INDEX IF NOT EXISTS chat_link_receipts_expiry ON chat_link_receipts(received_at);
  `);
}
function issueChatCode(db, discordId, at, randomBytes = crypto.randomBytes) {
  if (typeof discordId !== 'string' || !/^[1-9][0-9]{5,19}$/.test(discordId) ||
      !Number.isSafeInteger(at) || at < 0) throw failure('LINK_CODE_INVALID');
  const code = randomBytes(CHAT_CODE_BYTES).toString('hex').toUpperCase();
  if (!CHAT_CODE.test(code)) throw failure('LINK_CODE_INVALID');
  const expiresAt = at + CHAT_CODE_TTL_MS;
  transact(db, () => {
    const previousLink = db.prepare('SELECT roblox_user_id FROM roblox_links WHERE discord_user_id=?').get(discordId);
    if (previousLink) throw failure('LINK_ALREADY_CONNECTED');
    db.prepare('DELETE FROM chat_link_codes WHERE expires_at<=?').run(at);
    db.prepare(`INSERT INTO chat_link_codes (discord_user_id, code_hash, created_at, expires_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(discord_user_id) DO UPDATE SET
      code_hash=excluded.code_hash, created_at=excluded.created_at, expires_at=excluded.expires_at`)
      .run(discordId, hash(code), at, expiresAt);
  });
  return { code, expiresAt };
}
function normalizeChatLinkPayload(value, universeId, at) {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw failure('LINK_PAYLOAD_INVALID');
  const fields = ['userId', 'username', 'universeId', 'code', 'observedAt', 'eventId'];
  if (Object.keys(value).length !== fields.length || fields.some(key => !Object.hasOwn(value, key))) {
    throw failure('LINK_PAYLOAD_INVALID');
  }
  const userId = normalizeRobloxId(value.userId);
  const universe = normalizeUniverse(value.universeId);
  const code = typeof value.code === 'string' ? value.code.toUpperCase() : '';
  if (!userId || universe !== universeId || typeof value.username !== 'string' ||
      !USERNAME.test(value.username) || !CHAT_CODE.test(code) ||
      !Number.isSafeInteger(value.observedAt) ||
      Math.abs(value.observedAt - at) > CLOCK_TOLERANCE_MS ||
      typeof value.eventId !== 'string' || !GUID.test(value.eventId)) {
    throw failure('LINK_PAYLOAD_INVALID');
  }
  return { userId, username: value.username, universeId: universe,
    code, observedAt: value.observedAt, eventId: value.eventId };
}
function normalizeLinkStatusPayload(value, universeId) {
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
      Object.keys(value).length !== 2 || !Object.hasOwn(value, 'userId') ||
      !Object.hasOwn(value, 'universeId')) throw failure('LINK_PAYLOAD_INVALID');
  const userId = normalizeRobloxId(value.userId);
  if (!userId || normalizeUniverse(value.universeId) !== universeId) throw failure('LINK_PAYLOAD_INVALID');
  return userId;
}
function linkedRoblox(db, userId) {
  return Boolean(db.prepare('SELECT 1 FROM roblox_links WHERE roblox_user_id=?').get(userId));
}
function redeemChatCode(db, payload, at, queueRoleSync) {
  if (!Number.isSafeInteger(at) || typeof queueRoleSync !== 'function') throw failure('LINK_PAYLOAD_INVALID');
  const requestHash = hash([
    payload.userId, payload.username, payload.universeId,
    payload.code, payload.observedAt, payload.eventId,
  ].join('\n'));
  return transact(db, () => {
    const seen = db.prepare('SELECT * FROM chat_link_receipts WHERE event_id=?').get(payload.eventId);
    if (seen) {
      if (seen.request_hash !== requestHash || seen.roblox_user_id !== payload.userId) throw failure('LINK_EVENT_REPLAY');
      const current = db.prepare('SELECT discord_user_id FROM roblox_links WHERE roblox_user_id=?').get(payload.userId);
      if (!current || current.discord_user_id !== seen.discord_user_id) throw failure('LINK_REVOKED');
      return { status: 'duplicate', discordId: current.discord_user_id };
    }

    const pending = db.prepare('SELECT discord_user_id, expires_at FROM chat_link_codes WHERE code_hash=?')
      .get(hash(payload.code));
    if (!pending || pending.expires_at <= at) throw failure('LINK_CODE_INVALID');
    const discord = db.prepare('SELECT roblox_user_id FROM roblox_links WHERE discord_user_id=?')
      .get(pending.discord_user_id);
    const roblox = db.prepare('SELECT discord_user_id FROM roblox_links WHERE roblox_user_id=?')
      .get(payload.userId);
    if (discord || roblox) throw failure('LINK_ALREADY_CONNECTED');

    db.prepare('INSERT INTO roblox_links(discord_user_id,roblox_user_id,roblox_username,verified_at) VALUES(?,?,?,?)')
      .run(pending.discord_user_id, payload.userId, payload.username, at);
    db.prepare('DELETE FROM chat_link_codes WHERE discord_user_id=?').run(pending.discord_user_id);
    // Previous status events are not fresh evidence for a new linkage. Require
    // the Roblox server to re-check ownership after accepting /link.
    db.prepare('DELETE FROM vip_status WHERE roblox_user_id=?').run(payload.userId);
    db.prepare('INSERT INTO chat_link_receipts(event_id,request_hash,roblox_user_id,discord_user_id,received_at) VALUES(?,?,?,?,?)')
      .run(payload.eventId, requestHash, payload.userId, pending.discord_user_id, at);
    db.prepare('DELETE FROM chat_link_receipts WHERE received_at<?').run(at - RECEIPT_TTL_MS);
    queueRoleSync(db, pending.discord_user_id, at);
    return { status: 'linked', discordId: pending.discord_user_id };
  });
}
module.exports = {
  CHAT_CODE_TTL_MS, CHAT_CODE, installChatSchema, issueChatCode,
  normalizeChatLinkPayload, normalizeLinkStatusPayload, linkedRoblox, redeemChatCode,
};

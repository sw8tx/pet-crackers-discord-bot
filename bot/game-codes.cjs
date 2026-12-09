'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { ChannelType, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const { dataDirectory, readJson, writeJson, lock, problem, safeCode, snowflake, nonce, object, now,
  loadLayout, getPublicChannel, isOwnedMessage, fetchOwnedMessage, findOwnedMessage, ensurePublicPanel } = require('./community-core.cjs');
const { readEmojiIds } = require('./community-theme.cjs');
const { assertCurrentAdministrator } = require('./admin-authority.cjs');
const { historyAction, openCommunityHistory, handleCommunityHistoryInteraction } = require('./community-history.cjs');
const { CODE_VERSION: VERSION, CODE_IDS: IDS, CODE_LIMITS: LIMITS, gameCodeCardIds,
  buildGameCodePanel, buildGameCodeModal, buildGameCodeCard, buildGameCodeGuide, buildGameCodeStatus, buildGameCodeHistory } = require('./game-code-content.cjs');

const PANEL_IDS = [IDS.active, IDS.help, IDS.add];
const FORM_TTL = 15 * 60_000;
const DAY = 86400_000;
const MAX_ACTIVE = 25;
const MAX_RECORDS = 1000;
const MAX_RECORD_BYTES = 8192;
const INTEGRITY_RECORDS = 25;
const INTEGRITY_BYTES = 4 * 1024 * 1024;
const EXTRA_CODES = ['FORM_INVALID', 'FORM_EXPIRED', 'ACTION_FORBIDDEN', 'CODE_DUPLICATE', 'CODE_LIMIT', 'CODE_CAPACITY', 'CODE_CLOSED',
  'ADMIN_REQUIRED', 'ADMIN_STATE_UNCERTAIN', 'INTEGRITY_CHECK_PENDING'];
const indexPath = dir => path.join(dir, 'game-codes.json');
const recordsPath = dir => path.join(dir, 'game-codes', 'items');
const stateLock = dir => dir + ':game-codes-state';
const recordLock = (dir, id) => dir + ':game-code:' + id;
const formLock = (dir, userId) => dir + ':game-code-form:' + userId;
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000;
const nullableId = value => value === null || snowflake(value);
const rejected = error => [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(error?.status);
const administrator = (interaction, guild) => interaction.user.id === guild.ownerId || interaction.memberPermissions?.has(P.Administrator) === true;
function recordPath(dir, id) {
  if (!nonce(id)) throw problem('STATE_INVALID');
  return path.join(recordsPath(dir), id + '.json');
}
function formPath(dir, userId) {
  if (!snowflake(userId)) throw problem('FORM_INVALID');
  return path.join(dir, 'game-codes', 'forms', userId + '.json');
}
function parseDays(value) {
  if (typeof value !== 'string' || value.length > LIMITS.days) throw problem('FORM_INVALID');
  if (!value.trim()) return null;
  if (!/^[1-9][0-9]{0,2}$/.test(value.trim()) || Number(value.trim()) > 365) throw problem('FORM_INVALID');
  return Number(value.trim());
}
function clean(value) {
  return value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '').trim();
}
function validateState(state) {
  if (!object(state) || state.schema !== 1 || state.version !== VERSION || !snowflake(state.guildId) || !snowflake(state.botId) ||
      !snowflake(state.channelId) || !object(state.records) || !object(state.active) || Object.keys(state.records).length > MAX_RECORDS ||
      Object.keys(state.active).length > MAX_ACTIVE || (state.scanAfter !== null && !nonce(state.scanAfter)) ||
      (state.integrityAfter !== undefined && state.integrityAfter !== null && !nonce(state.integrityAfter))) throw problem('STATE_INVALID');
  const codes = new Set();
  for (const [id, meta] of Object.entries(state.records)) {
    if (!nonce(id) || !object(meta) || typeof meta.codeKey !== 'string' || !/^[A-Z0-9_-]{1,40}$/.test(meta.codeKey) || codes.has(meta.codeKey) ||
        !snowflake(meta.hostId) || !timestamp(meta.createdAt) || (meta.expiresAt !== null && (!timestamp(meta.expiresAt) ||
          meta.expiresAt <= meta.createdAt || meta.expiresAt > meta.createdAt + 365 * DAY))) throw problem('STATE_INVALID');
    if (Object.hasOwn(meta, 'queued') && (typeof meta.queued !== 'boolean' || meta.queued !== (state.active[id] === true))) throw problem('STATE_INVALID');
    codes.add(meta.codeKey);
  }
  for (const [id, value] of Object.entries(state.active)) if (value !== true || !Object.hasOwn(state.records, id)) throw problem('STATE_INVALID');
  return state;
}
function validateRecord(record, id, state) {
  if (!object(record) || record.schema !== 1 || record.version !== VERSION || !nonce(id) || record.nonce !== id ||
      record.guildId !== state.guildId || record.channelId !== state.channelId || !snowflake(record.sourceMessageId) ||
      !snowflake(record.hostId) || !snowflake(record.createdInteractionId) || !timestamp(record.createdAt) ||
      typeof record.code !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(record.code) || record.codeKey !== record.code.toUpperCase() ||
      typeof record.reward !== 'string' || !record.reward.trim() || record.reward.length > LIMITS.reward ||
      (record.expiresAt !== null && (!timestamp(record.expiresAt) || record.expiresAt < record.createdAt + DAY || record.expiresAt > record.createdAt + 365 * DAY)) ||
      !['listed', 'expired', 'withdrawn'].includes(record.status) || !nullableId(record.messageId) ||
      typeof record.messageAttempted !== 'boolean' || (record.messageId && !record.messageAttempted) ||
      typeof record.unavailable !== 'boolean' || (record.unavailable && !record.messageId) ||
      !Number.isSafeInteger(record.revision) || record.revision < 0 ||
      (record.renderedRevision !== null && (!Number.isSafeInteger(record.renderedRevision) || record.renderedRevision < 0 || record.renderedRevision > record.revision)) ||
      (record.renderHash !== null && (typeof record.renderHash !== 'string' || !/^[a-f0-9]{64}$/.test(record.renderHash))) ||
      !nullableId(record.finalizedBy) || !nullableId(record.finalInteractionId) ||
      (record.finalizedAt !== null && !timestamp(record.finalizedAt)) || typeof record.withdrawReason !== 'string' || record.withdrawReason.length > LIMITS.reason) throw problem('STATE_INVALID');
  if (record.status === 'listed' && (record.finalizedAt !== null || record.finalizedBy !== null || record.finalInteractionId !== null || record.withdrawReason)) throw problem('STATE_INVALID');
  if (record.status === 'expired' && (record.expiresAt === null || !timestamp(record.finalizedAt) || record.finalizedAt < record.expiresAt ||
      record.finalizedBy !== null || record.finalInteractionId !== null || record.withdrawReason)) throw problem('STATE_INVALID');
  if (record.status === 'withdrawn' && (!timestamp(record.finalizedAt) || !snowflake(record.finalizedBy) || !snowflake(record.finalInteractionId) || !record.withdrawReason.trim())) throw problem('STATE_INVALID');
  const meta = state.records[id];
  if (meta && ['codeKey', 'hostId', 'createdAt', 'expiresAt'].some(key => meta[key] !== record[key])) throw problem('STATE_INVALID');
  if (meta && !state.active[id] && record.status === 'listed' && !record.unavailable) throw problem('STATE_INVALID');
  return record;
}
async function bound(client, dir, allowMissing = false) {
  const context = await loadLayout(client, dir);
  if (!snowflake(context.layout.channelIds.codes)) throw problem('LAYOUT_PENDING');
  const raw = await readJson(indexPath(dir), 512 * 1024);
  const state = raw === null ? null : validateState(raw);
  if (!state && !allowMissing) throw problem('LAYOUT_PENDING');
  if (state && (state.guildId !== context.guild.id || state.botId !== context.botId || state.channelId !== context.layout.channelIds.codes)) throw problem('GUILD_BINDING_CONFLICT');
  return { ...context, state };
}
async function readRecord(dir, id, state) { return validateRecord(await readJson(recordPath(dir, id), MAX_RECORD_BYTES), id, state); }
const saveRecord = (dir, record) => writeJson(recordPath(dir, record.nonce), record);
const metaFor = (record, queued) => ({ codeKey: record.codeKey, hostId: record.hostId, createdAt: record.createdAt, expiresAt: record.expiresAt, queued });
async function recordNames(dir) {
  let directory;
  try { directory = await fs.opendir(recordsPath(dir)); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const names = []; let entries = 0;
  for await (const entry of directory) {
    if (++entries > MAX_RECORDS * 2) throw problem('STATE_INVALID');
    if (entry.isFile() && /^[a-f0-9]{24}\.json$/.test(entry.name)) names.push(entry.name.slice(0, -5));
    else if (!entry.isFile() || !/^[a-f0-9]{24}\.json\.[a-f0-9]{24}\.tmp$/.test(entry.name)) throw problem('STATE_INVALID');
    if (names.length > MAX_RECORDS) throw problem('CODE_CAPACITY');
  }
  return names.sort();
}
function indexRecord(state, record) {
  if (Object.keys(state.records).length >= MAX_RECORDS) throw problem('CODE_CAPACITY');
  if (Object.values(state.records).some(meta => meta.codeKey === record.codeKey)) throw problem('STATE_INVALID');
  const queued = !record.unavailable && (record.status === 'listed' || record.renderedRevision !== record.revision || !record.messageId);
  if (queued && Object.keys(state.active).length >= MAX_ACTIVE) throw problem('CODE_LIMIT');
  state.records[record.nonce] = metaFor(record, queued);
  if (queued) state.active[record.nonce] = true;
}
const uncheckedRecords = state => Object.values(state.records).filter(meta => !Object.hasOwn(meta, 'queued')).length;
async function assertCreationReady(dir, state) {
  if (uncheckedRecords(state) || (await recordNames(dir)).some(id => !Object.hasOwn(state.records, id))) throw problem('INTEGRITY_CHECK_PENDING');
}
async function auditRecord(dir, id, state, budget) {
  let file;
  try {
    // A normal writer atomically replaces this file. Reading through one open
    // handle keeps its size and contents from different revisions apart.
    file = await fs.open(recordPath(dir, id), 'r');
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_RECORD_BYTES) throw problem('STATE_INVALID');
    if (stat.size > budget.bytes) return null;
    const source = await file.readFile('utf8');
    const bytes = Buffer.byteLength(source);
    if (bytes > MAX_RECORD_BYTES || bytes > budget.bytes) throw problem('STATE_INVALID');
    const record = validateRecord(JSON.parse(source), id, state);
    budget.bytes -= bytes; budget.records--;
    return record;
  } catch { throw problem('STATE_INVALID'); }
  finally { if (file) await file.close(); }
}
async function auditRecords(dir, state) {
  // Local work under the state queue only: never wait on a record queue or
  // Discord here. A concurrently saved terminal result may still be active
  // until its card is rendered and releaseActive commits the queue change.
  const names = await recordNames(dir);
  const orphans = names.filter(id => !Object.hasOwn(state.records, id));
  const ids = Object.keys(state.records).sort();
  const ordered = [...ids.filter(id => !state.integrityAfter || id > state.integrityAfter),
    ...ids.filter(id => state.integrityAfter && id <= state.integrityAfter)];
  const pending = ordered.filter(id => !Object.hasOwn(state.records[id], 'queued'));
  const checked = ordered.filter(id => Object.hasOwn(state.records[id], 'queued'));
  const budget = { records: INTEGRITY_RECORDS, bytes: INTEGRITY_BYTES };
  let recovered = 0;
  for (const id of [...orphans, ...pending, ...checked]) {
    if (!budget.records) break;
    const record = await auditRecord(dir, id, state, budget);
    if (!record) break;
    if (!Object.hasOwn(state.records, id)) { indexRecord(state, record); recovered++; }
    else {
      state.records[id].queued = state.active[id] === true;
      state.integrityAfter = id === ids.at(-1) ? null : id;
    }
  }
  validateState(state);
  return orphans.length - recovered + uncheckedRecords(state);
}
async function initialize(client, dir) {
  return lock(stateLock(dir), async () => {
    const context = await bound(client, dir, true);
    let { state } = context;
    if (!state) {
      if ((await recordNames(dir)).length || await readJson(path.join(dir, 'game-codes-panel.json'), 32768)) throw problem('STATE_INVALID');
      state = { schema: 1, version: VERSION, guildId: context.guild.id, botId: context.botId,
        channelId: context.layout.channelIds.codes, records: {}, active: {}, scanAfter: null, integrityAfter: null };
      await writeJson(indexPath(dir), state);
      return { state, integrityRemaining: 0 };
    }
    const integrityRemaining = await auditRecords(dir, state);
    await writeJson(indexPath(dir), state);
    return { state, integrityRemaining };
  });
}
async function releaseActive(client, dir, id) {
  await lock(stateLock(dir), async () => {
    const { state } = await bound(client, dir);
    if (!state.records[id]) throw problem('STATE_INVALID');
    if (state.active[id] || state.records[id].queued !== false) {
      delete state.active[id]; state.records[id].queued = false;
      await writeJson(indexPath(dir), state);
    }
  });
}
async function panelBinding(client, dir) {
  const context = await bound(client, dir);
  const panel = await readJson(path.join(dir, 'game-codes-panel.json'), 32768);
  if (!panel || panel.schema !== 1 || panel.guildId !== context.state.guildId || panel.channelId !== context.state.channelId ||
      !snowflake(panel.messageId)) throw problem('FORM_INVALID');
  return { ...context, panel };
}
async function panelSource(dir, interaction) {
  const context = await panelBinding(interaction.client, dir);
  if (context.panel.messageId !== interaction.message?.id || interaction.guildId !== context.state.guildId ||
      interaction.channelId !== context.state.channelId || !isOwnedMessage(interaction.message, context.botId, PANEL_IDS)) throw problem('FORM_INVALID');
  return context;
}
async function codeChannel(client, dir, reference) {
  const cache = client.guilds.cache.get(reference.guildId)?.channels.cache;
  const context = await getPublicChannel(client, dir, 'codes');
  if (context.guild.id !== reference.guildId || context.channel.id !== reference.channelId) throw problem('GUILD_BINDING_CONFLICT');
  const { guild, channel, me } = context;
  const assertCurrent = () => {
    if (cache && (guild.channels.cache !== cache || cache.get(reference.channelId) !== channel)) throw problem('SAVED_CHANNEL_UNAVAILABLE');
    if (guild.available === false || channel.guildId !== reference.guildId || channel.id !== reference.channelId) throw problem('GUILD_BINDING_CONFLICT');
    if (![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) throw problem('CHANNEL_TYPE_CONFLICT');
    if (channel.viewable === false || (BigInt(channel.flags?.bitfield || 0) & (1n << 17n)) ||
        channel.permissionsFor(guild.roles.everyone)?.has(P.ViewChannel) !== true) throw problem('PRIVATE_CHANNEL_CONFLICT');
    if (![P.ViewChannel, P.SendMessages, P.ReadMessageHistory].every(bit => channel.permissionsFor(me)?.has(bit) === true)) throw problem('MISSING_PERMISSIONS');
  };
  assertCurrent();
  return { ...context, assertCurrent };
}
function recordSource(record, interaction, botId) {
  if (record.unavailable) throw problem('MESSAGE_UNAVAILABLE');
  if (!record.messageId || record.messageId !== interaction.message?.id || record.guildId !== interaction.guildId ||
      record.channelId !== interaction.channelId || !isOwnedMessage(interaction.message, botId, gameCodeCardIds(record.nonce))) throw problem('FORM_INVALID');
}
function validateForm(form, interaction, id, kind, options, recordNonce = null) {
  if (!object(form) || form.schema !== 1 || form.nonce !== id || !nonce(id) || form.kind !== kind ||
      form.recordNonce !== recordNonce || form.userId !== interaction.user.id || form.guildId !== interaction.guildId ||
      form.channelId !== interaction.channelId || form.sourceMessageId !== interaction.message?.id ||
      !timestamp(form.expiresAt) || form.usedAt !== null) throw problem('FORM_INVALID');
  if (form.expiresAt <= now(options)) throw problem('FORM_EXPIRED');
  return form;
}
async function openForm(dir, interaction, kind, options, recordNonce = null) {
  return lock(formLock(dir, interaction.user.id), async () => {
    const context = kind === 'add' ? await panelSource(dir, interaction) : await bound(interaction.client, dir);
    if (!administrator(interaction, context.guild)) throw problem('ACTION_FORBIDDEN');
    if (kind === 'withdraw') {
      if (!context.state.active[recordNonce]) throw problem('CODE_CLOSED');
      const record = await readRecord(dir, recordNonce, context.state);
      recordSource(record, interaction, context.botId);
      if (record.status !== 'listed' || (record.expiresAt !== null && record.expiresAt <= now(options))) throw problem('CODE_CLOSED');
    }
    const form = { schema: 1, nonce: crypto.randomBytes(12).toString('hex'), kind, recordNonce,
      userId: interaction.user.id, guildId: interaction.guildId, channelId: interaction.channelId,
      sourceMessageId: interaction.message.id, expiresAt: now(options) + FORM_TTL, usedAt: null };
    await writeJson(formPath(dir, interaction.user.id), form);
    return form;
  });
}
function addFields(interaction) {
  const values = {};
  for (const key of ['code', 'reward', 'days']) {
    let value;
    try { value = interaction.fields.getTextInputValue(key); } catch { throw problem('FORM_INVALID'); }
    if (typeof value !== 'string' || value.length > LIMITS[key]) throw problem('FORM_INVALID');
    values[key] = value;
  }
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(values.code) || !clean(values.reward)) throw problem('FORM_INVALID');
  return { code: values.code, codeKey: values.code.toUpperCase(), reward: clean(values.reward), days: parseDays(values.days) };
}
async function activeRecords(dir, state, options) {
  const records = [];
  for (const id of Object.keys(state.active)) {
    const record = await readRecord(dir, id, state);
    if (record.status === 'listed' && record.messageId && !record.unavailable && (record.expiresAt === null || record.expiresAt > now(options))) records.push(record);
  }
  return records.sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity) || a.code.localeCompare(b.code));
}
async function refreshHub(client, dir, options) {
  return lock(dir + ':game-codes-hub', async () => {
    // Serialize the snapshot as well as the edit, so an older publication
    // cannot overwrite a newer count after waiting for Discord or disk I/O.
    const { state, guild } = await bound(client, dir);
    options = { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, guild) };
    const records = await activeRecords(dir, state, options);
    return ensurePublicPanel(client, { ...options, dataDir: dir, feature: 'game-codes-panel', channelKey: 'codes', version: VERSION,
      payload: buildGameCodePanel({ ...options, activeCount: records.length, hasRecords: Object.keys(state.records).length > 0 }), expectedIds: PANEL_IDS });
  });
}
async function finishRecord(dir, record, status, options, interaction = null, reason = '') {
  if (record.status !== 'listed') return false;
  record.status = status; record.finalizedAt = now(options); record.finalizedBy = interaction?.user.id || null;
  record.finalInteractionId = interaction?.id || null; record.withdrawReason = reason; record.revision++;
  await saveRecord(dir, record);
  return true;
}
function payloadFor(record, options) {
  const payload = buildGameCodeCard({ code: record, emojiIds: options.emojiIds || {} });
  return { payload, hash: crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex') };
}
async function unavailable(client, dir, record, error) {
  if (error?.code === 'MESSAGE_UNAVAILABLE' && record.messageId) {
    record.unavailable = true; await saveRecord(dir, record); await releaseActive(client, dir, record.nonce);
  }
  throw error;
}
async function renderRecord(client, dir, record, message, botId, options) {
  const { payload, hash } = payloadFor(record, options);
  if (record.renderedRevision === record.revision && record.renderHash === hash) return;
  await codeChannel(client, dir, record);
  const edited = await message.edit(payload);
  if (edited?.id !== record.messageId || !isOwnedMessage(edited, botId, gameCodeCardIds(record.nonce))) throw problem('MESSAGE_CONFLICT');
  record.renderedRevision = record.revision; record.renderHash = hash; await saveRecord(dir, record);
}
async function resumeRecord(client, dir, id, options) {
  return lock(recordLock(dir, id), async () => {
    const { state, guild } = await bound(client, dir);
    if (!state.records[id]) throw problem('STATE_INVALID');
    const record = await readRecord(dir, id, state);
    if (record.unavailable) { await releaseActive(client, dir, id); return record; }
    options = { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, guild) };
    if (record.status === 'listed' && record.expiresAt !== null && record.expiresAt <= now(options)) await finishRecord(dir, record, 'expired', options);
    if (record.status !== 'listed' && !record.messageAttempted && !record.messageId) {
      await releaseActive(client, dir, id); return record;
    }
    const { channel, botId } = await codeChannel(client, dir, record);
    let message;
    try { message = record.messageId ? await fetchOwnedMessage(channel, record.messageId, botId, gameCodeCardIds(id))
      : record.messageAttempted ? await findOwnedMessage(channel, botId, gameCodeCardIds(id)) : null; }
    catch (error) { return unavailable(client, dir, record, error); }
    if (message && !record.messageId) { record.messageId = message.id; await saveRecord(dir, record); }
    if (!message) {
      if (record.messageAttempted) throw problem('MESSAGE_CREATE_UNCERTAIN');
      record.messageAttempted = true; await saveRecord(dir, record);
      const { payload, hash } = payloadFor(record, options);
      let sendStarted = false;
      try {
        const fresh = await codeChannel(client, dir, record);
        if (record.expiresAt !== null && record.expiresAt <= now(options)) {
          record.messageAttempted = false;
          await finishRecord(dir, record, 'expired', options);
          await releaseActive(client, dir, id);
          return record;
        }
        sendStarted = true;
        message = await fresh.channel.send({ ...payload, nonce: id, enforceNonce: true });
      } catch (error) {
        // A failed post-marker preflight is definitely unsent. Once POST has
        // begun, retain the marker unless Discord proves it was rejected.
        if (!sendStarted || rejected(error)) { record.messageAttempted = false; await saveRecord(dir, record); }
        throw error;
      }
      if (!isOwnedMessage(message, botId, gameCodeCardIds(id))) throw problem('MESSAGE_CONFLICT');
      record.messageId = message.id; record.renderedRevision = record.revision; record.renderHash = hash; await saveRecord(dir, record);
    }
    await renderRecord(client, dir, record, message, botId, options);
    if (record.status !== 'listed') await releaseActive(client, dir, id);
    return record;
  });
}
async function addCode(dir, interaction, formId, options) {
  const fields = addFields(interaction);
  const source = await panelSource(dir, interaction);
  const initialForm = validateForm(await readJson(formPath(dir, interaction.user.id), 4096), interaction, formId, 'add', options);
  const existing = await readJson(recordPath(dir, formId), MAX_RECORD_BYTES);
  if (existing) {
    validateRecord(existing, formId, source.state);
    if (existing.hostId !== interaction.user.id || existing.sourceMessageId !== initialForm.sourceMessageId) throw problem('FORM_INVALID');
  }
  const { channel, botId } = await getPublicChannel(interaction.client, dir, 'codes');
  await fetchOwnedMessage(channel, interaction.message.id, botId, PANEL_IDS);
  let authority;
  if (!existing) {
    if (!administrator(interaction, source.guild)) throw problem('ACTION_FORBIDDEN');
    // This remote check must not hold the native modal's local form queue.
    // The form, exact fields and slot limits are revalidated before committing.
    authority = await assertCurrentAdministrator(source.guild, interaction.user.id);
    const refreshed = await getPublicChannel(interaction.client, dir, 'codes');
    await fetchOwnedMessage(refreshed.channel, interaction.message.id, botId, PANEL_IDS);
  }
  const surface = await codeChannel(interaction.client, dir, source.state);
  const record = await lock(formLock(dir, interaction.user.id), () => lock(stateLock(dir), async () => {
    const { state } = await panelSource(dir, interaction);
    const form = validateForm(await readJson(formPath(dir, interaction.user.id), 4096), interaction, formId, 'add', options);
    if (existing && !state.records[formId]) indexRecord(state, await readRecord(dir, formId, state));
    let record;
    if (state.records[formId]) {
      record = await readRecord(dir, formId, state);
      if (record.hostId !== interaction.user.id || record.sourceMessageId !== form.sourceMessageId || record.code !== fields.code ||
          record.reward !== fields.reward || record.expiresAt !== (fields.days === null ? null : record.createdAt + fields.days * DAY)) throw problem('FORM_INVALID');
    } else {
      if (existing) throw problem('STATE_INVALID');
      if (Object.values(state.records).some(meta => meta.codeKey === fields.codeKey)) throw problem('CODE_DUPLICATE');
      if (Object.keys(state.active).length >= MAX_ACTIVE) throw problem('CODE_LIMIT');
      if (Object.keys(state.records).length >= MAX_RECORDS) throw problem('CODE_CAPACITY');
      await assertCreationReady(dir, state);
      authority.assertCurrent(); surface.assertCurrent();
      const createdAt = now(options);
      record = { schema: 1, version: VERSION, nonce: formId, guildId: state.guildId, channelId: state.channelId,
        sourceMessageId: form.sourceMessageId, hostId: interaction.user.id, createdInteractionId: interaction.id,
        createdAt, expiresAt: fields.days === null ? null : createdAt + fields.days * DAY,
        code: fields.code, codeKey: fields.codeKey, reward: fields.reward,
        status: 'listed', finalizedAt: null, finalizedBy: null, finalInteractionId: null, withdrawReason: '',
        messageId: null, messageAttempted: false, unavailable: false, revision: 0, renderedRevision: null, renderHash: null };
      validateRecord(record, formId, state);
      await saveRecord(dir, record);
      state.records[formId] = metaFor(record, true); state.active[formId] = true;
    }
    await writeJson(indexPath(dir), state);
    form.usedAt = now(options); await writeJson(formPath(dir, interaction.user.id), form);
    return record;
  }));
  try {
    const posted = await resumeRecord(interaction.client, dir, record.nonce, options);
    await answer(interaction, posted.unavailable ? 'The saved code card is no longer available. It will not be posted again.'
      : posted.status === 'listed' ? 'The official team-listed code is published. Members can copy it from its card.'
      : 'The code’s announced expiry has passed. It is not listed as active.', posted).catch(() => {});
  } catch { await answer(interaction, 'The code is saved. Publishing is still being checked; it will not be duplicated.').catch(() => {}); }
  await refreshHub(interaction.client, dir, options).catch(() => {});
}
async function withdrawCode(dir, interaction, recordId, formId, options, acknowledgement) {
  return lock(recordLock(dir, recordId), async () => {
    const ack = await acknowledgement; if (!ack.ok) throw ack.error;
    const { state, guild, botId } = await bound(interaction.client, dir);
    const form = validateForm(await readJson(formPath(dir, interaction.user.id), 4096), interaction, formId, 'withdraw', options, recordId);
    if (!state.records[recordId]) throw problem('FORM_INVALID');
    const record = await readRecord(dir, recordId, state);
    recordSource(record, interaction, botId);
    if (record.status !== 'listed') throw problem('CODE_CLOSED');
    let reason;
    try { reason = interaction.fields.getTextInputValue('reason'); } catch { throw problem('FORM_INVALID'); }
    if (typeof reason !== 'string' || reason.length > LIMITS.reason || !clean(reason)) throw problem('FORM_INVALID');
    options = { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, guild) };
    const { channel } = await getPublicChannel(interaction.client, dir, 'codes');
    let message;
    try { message = await fetchOwnedMessage(channel, record.messageId, botId, gameCodeCardIds(recordId)); }
    catch (error) { return unavailable(interaction.client, dir, record, error); }
    let authority;
    if (record.expiresAt === null || record.expiresAt > now(options)) {
      if (!administrator(interaction, guild)) throw problem('ACTION_FORBIDDEN');
      authority = await assertCurrentAdministrator(guild, interaction.user.id);
      const refreshed = await getPublicChannel(interaction.client, dir, 'codes');
      try { message = await fetchOwnedMessage(refreshed.channel, record.messageId, botId, gameCodeCardIds(recordId)); }
      catch (error) { return unavailable(interaction.client, dir, record, error); }
    }
    const surface = await codeChannel(interaction.client, dir, record);
    await lock(formLock(dir, interaction.user.id), async () => {
      // The form can be superseded while a source/authority read is pending.
      // Preserve the newer form and re-evaluate the absolute expiry at commit.
      const current = validateForm(await readJson(formPath(dir, interaction.user.id), 4096), interaction, formId, 'withdraw', options, recordId);
      surface.assertCurrent();
      if (record.expiresAt !== null && record.expiresAt <= now(options)) await finishRecord(dir, record, 'expired', options);
      else { authority.assertCurrent(); await finishRecord(dir, record, 'withdrawn', options, interaction, clean(reason)); }
      current.usedAt = now(options); await writeJson(formPath(dir, interaction.user.id), current);
    });
    try { await renderRecord(interaction.client, dir, record, message, botId, options); }
    catch { await answer(interaction, 'The closed listing is saved. Its public card is still refreshing.', record); return; }
    await releaseActive(interaction.client, dir, recordId);
    await answer(interaction, record.status === 'withdrawn' ? 'The code is withdrawn and its public reason is saved.'
      : 'The announced expiry has passed. The card is now marked Expired.', record);
  });
}
async function answer(interaction, content, record) {
  const payload = typeof content === 'string' ? buildGameCodeStatus(content, record) : content;
  if (interaction.deferred) { payload.flags = MessageFlags.IsComponentsV2; await interaction.editReply(payload); }
  else await interaction.reply(payload);
}
function codeHistory(interaction, options) {
  const dir = dataDirectory(options);
  return { ...options, dataDir: dir, feature: 'game-codes', pageSize: 5, initialFilter: 'active',
    filters: [{ value: 'active', label: 'Active Codes', description: 'Current team-listed codes.', emoji: { name: '🎟️' } },
      { value: 'archive', label: 'Expired & Withdrawn', description: 'Previous listings and their saved status.', emoji: { name: '📦' } }],
    async bind() {
      const context = await panelBinding(interaction.client, dir);
      return { guildId: context.state.guildId, channelId: context.state.channelId, botId: context.botId,
        sourceMessageId: context.panel.messageId, sourceIds: PANEL_IDS, context };
    },
    async list({ filter, binding }) {
      const { state } = binding.context;
      const active = new Set();
      const preparing = new Set();
      for (const id of Object.keys(state.active)) {
        const record = await readRecord(dir, id, state);
        if (!record.unavailable && record.status === 'listed' && (record.expiresAt === null || record.expiresAt > now(options))) {
          if (record.messageId) active.add(id); else preparing.add(id);
        }
      }
      return Object.entries(state.records).filter(([id]) => filter === 'active' ? active.has(id) : !active.has(id) && !preparing.has(id))
        .sort((a, b) => b[1].createdAt - a[1].createdAt || b[0].localeCompare(a[0])).map(([id]) => id);
    },
    async render({ ids, filter, binding }) {
      const { state, guild } = binding.context;
      const { channel, botId } = await getPublicChannel(interaction.client, dir, 'codes');
      const records = [];
      for (const id of ids) {
        const record = await readRecord(dir, id, state);
        let historyAvailability = record.unavailable ? 'unavailable' : record.messageId ? 'visible' : 'pending';
        if (historyAvailability === 'visible') {
          try { await fetchOwnedMessage(channel, record.messageId, botId, gameCodeCardIds(id)); }
          catch (error) { if (error?.code === 'MESSAGE_UNAVAILABLE') historyAvailability = 'unavailable'; else throw error; }
        }
        records.push({ ...record, historyAvailability,
          historyExpired: record.status === 'listed' && record.expiresAt !== null && record.expiresAt <= now(options) });
      }
      const emojiIds = await readEmojiIds(dir, guild);
      // Private pagination must not reveal saved listing content using the
      // public-channel snapshot taken before the final original-card read.
      await codeChannel(interaction.client, dir, state);
      return buildGameCodeHistory({ records, filter, emojiIds });
    } };
}
async function provisionGameCodes(client, options = {}) {
  const dir = dataDirectory(options);
  return lock(dir + ':game-codes-provision', async () => {
    const result = { status: 'pending', version: VERSION, guildId: null, created: false, updated: false, completed: 0 };
    try {
      const { state, integrityRemaining } = await initialize(client, dir); result.guildId = state.guildId;
      result.integrityRemaining = integrityRemaining;
      const ids = Object.keys(state.active).sort();
      const ordered = [...ids.filter(id => !state.scanAfter || id > state.scanAfter), ...ids.filter(id => state.scanAfter && id <= state.scanAfter)];
      let last = state.scanAfter;
      for (const id of ordered.slice(0, 5)) {
        last = id;
        try { const record = await resumeRecord(client, dir, id, options); if (record.status !== 'listed') result.completed++; }
        catch (error) { if (error?.code !== 'MESSAGE_UNAVAILABLE') result.code ||= safeCode(error, EXTRA_CODES); }
      }
      await lock(stateLock(dir), async () => {
        const { state: current } = await bound(client, dir); current.scanAfter = last; await writeJson(indexPath(dir), current);
      });
      // Existing records recover independently, even if staff removed the hub.
      try { Object.assign(result, await refreshHub(client, dir, options)); }
      catch (error) { result.code ||= safeCode(error, EXTRA_CODES); }
      if (integrityRemaining) result.code ||= 'INTEGRITY_CHECK_PENDING';
      result.status = result.code ? 'pending' : 'complete';
    } catch (error) { result.status = 'pending'; result.code ||= safeCode(error, EXTRA_CODES); }
    await writeJson(path.join(dir, 'game-codes-status.json'), { ...result, updatedAt: new Date(now(options)).toISOString() }).catch(() => {});
    return result;
  });
}
function route(interaction) {
  const id = interaction?.customId;
  if (typeof id !== 'string') return null;
  if (interaction.isButton?.() && PANEL_IDS.includes(id)) return { action: id };
  if (interaction.isButton?.() && id.startsWith(IDS.withdraw) && nonce(id.slice(IDS.withdraw.length))) return { action: 'withdraw', id: id.slice(IDS.withdraw.length) };
  if (interaction.isModalSubmit?.() && id.startsWith(IDS.addForm) && nonce(id.slice(IDS.addForm.length))) return { action: 'addForm', id: id.slice(IDS.addForm.length) };
  if (interaction.isModalSubmit?.() && id.startsWith(IDS.withdrawForm)) {
    const parts = id.slice(IDS.withdrawForm.length).split(':');
    if (parts.length === 2 && parts.every(nonce)) return { action: 'withdrawForm', recordId: parts[0], id: parts[1] };
  }
  return null;
}
async function handleGameCodeInteraction(interaction, options = {}) {
  if (historyAction('game-codes', interaction)) return handleCommunityHistoryInteraction(interaction, codeHistory(interaction, options));
  const selected = route(interaction);
  if (!selected || ![interaction.id, interaction.guildId, interaction.channelId, interaction.user?.id, interaction.client?.user?.id].every(snowflake) ||
      interaction.deferred || interaction.replied || interaction.user.bot) return false;
  let acknowledgementStarted = false; let acknowledgementConfirmed = false;
  try {
    const dir = dataDirectory(options);
    if (selected.action === IDS.active) return openCommunityHistory(interaction, codeHistory(interaction, options));
    if (selected.action === IDS.add || selected.action === 'withdraw') {
      const kind = selected.action === IDS.add ? 'add' : 'withdraw';
      const form = await openForm(dir, interaction, kind, options, kind === 'withdraw' ? selected.id : null);
      acknowledgementStarted = true;
      await interaction.showModal(buildGameCodeModal({ nonce: form.nonce, kind, recordNonce: form.recordNonce }));
      return true;
    }
    acknowledgementStarted = true;
    const acknowledgement = interaction.deferReply({ flags: MessageFlags.Ephemeral }).then(() => {
      acknowledgementConfirmed = true; return { ok: true };
    }, error => ({ ok: false, error }));
    if (selected.action === 'withdrawForm') {
      // Reserve mutation order before the ACK resolves.
      await withdrawCode(dir, interaction, selected.recordId, selected.id, options, acknowledgement);
      await refreshHub(interaction.client, dir, options).catch(() => {}); return true;
    }
    const ack = await acknowledgement; if (!ack.ok) throw ack.error;
    if (selected.action === 'addForm') await addCode(dir, interaction, selected.id, options);
    else {
      const { state, guild } = await panelSource(dir, interaction);
      options = { ...options, emojiIds: options.emojiIds ?? await readEmojiIds(dir, guild) };
      await answer(interaction, buildGameCodeGuide(options));
    }
  } catch (error) {
    if (acknowledgementStarted && !acknowledgementConfirmed) return true;
    const code = safeCode(error, EXTRA_CODES);
    const wording = code === 'ACTION_FORBIDDEN' ? 'Only server administrators can publish or withdraw game codes.'
      : code === 'ADMIN_REQUIRED' ? 'You no longer have current server administrator access. No new code listing or withdrawal was saved.'
      : code === 'ADMIN_STATE_UNCERTAIN' ? 'Current administrator access could not be verified. No new code listing or withdrawal was saved. Try again from the original card or panel.'
      : ['FORM_INVALID', 'FORM_EXPIRED'].includes(code) ? 'This form is invalid, expired or already used. Open a fresh form. Codes use 1–40 letters, numbers, underscores or hyphens; expiry is blank or 1–365 days.'
      : code === 'CODE_DUPLICATE' ? 'That code has already been saved. Code names are matched without letter-case differences, including expired and withdrawn listings.'
      : code === 'CODE_LIMIT' ? 'Twenty-five codes are listed or still finishing. Wait for one to expire or withdraw a listing before adding another.'
      : code === 'CODE_CAPACITY' ? 'The retained-code limit has been reached. Existing listings are preserved; please ask the team for help.'
      : code === 'INTEGRITY_CHECK_PENDING' ? 'Saved code listings are being checked after an update. Existing codes are preserved. Try adding a code again shortly; /server-status shows the check progress.'
      : code === 'CODE_CLOSED' ? 'This listing is already closed or its announced expiry has passed.'
      : code === 'MESSAGE_UNAVAILABLE' ? 'The original code card is unavailable. It will not be recreated automatically.'
      : 'This request could not finish yet. Saved codes are preserved and checked again automatically.';
    await answer(interaction, wording).catch(() => {});
  }
  return true;
}

module.exports = { provisionGameCodes, handleGameCodeInteraction, parseDays };

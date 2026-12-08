'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { ChannelType, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const {
  dataDirectory, readJson, writeJson, lock, problem, safeCode, snowflake, nonce, object, now,
  loadLayout, getPublicChannel, isOwnedMessage, componentIds, findOwnedMessage, fetchOwnedMessage, ensurePublicPanel,
} = require('./community-core.cjs');
const { readEmojiIds } = require('./community-theme.cjs');
const { assertCurrentAdministrator } = require('./admin-authority.cjs');
const { historyAction, openCommunityHistory, handleCommunityHistoryInteraction } = require('./community-history.cjs');
const {
  GIVEAWAY_VERSION: VERSION, GIVEAWAY_IDS: IDS, GIVEAWAY_LIMITS: LIMITS,
  buildGiveawayPanel, buildGiveawayModal, giveawayCardIds, buildGiveawayCard,
  buildGiveawayHelp, buildGiveawayStatus, buildGiveawayHistory,
} = require('./giveaway-content.cjs');

const PANEL_IDS = [IDS.create, IDS.active, IDS.help];
const FORM_TTL = 15 * 60_000;
const CREATE_COOLDOWN = 60_000;
const MIN_DURATION = 10 * 60_000;
const MAX_DURATION = 7 * 24 * 60 * 60_000;
const MAX_ACTIVE = 10;
const MAX_RECORDS = 1000;
const MAX_ENTRIES = 10000;
const MAX_RECORD_BYTES = 2 * 1024 * 1024;
const INTEGRITY_RECORDS = 25;
const INTEGRITY_BYTES = 4 * 1024 * 1024;
const EXTRA_CODES = ['FORM_INVALID', 'FORM_EXPIRED', 'ACTION_FORBIDDEN', 'GIVEAWAY_CLOSED',
  'GIVEAWAY_LIMIT', 'GIVEAWAY_CAPACITY', 'GIVEAWAY_COOLDOWN', 'DRAW_INVALID', 'ADMIN_REQUIRED', 'ADMIN_STATE_UNCERTAIN',
  'INTEGRITY_CHECK_PENDING', 'CHANNEL_STATE_UNCERTAIN'];
const indexPath = dir => path.join(dir, 'giveaways.json');
const recordsPath = dir => path.join(dir, 'giveaways', 'items');
const stateLock = dir => dir + ':giveaways-state';
const recordLock = (dir, id) => dir + ':giveaway:' + id;
const formLock = (dir, userId) => dir + ':giveaway-form:' + userId;
function recordPath(dir, id) {
  if (!nonce(id)) throw problem('STATE_INVALID');
  return path.join(recordsPath(dir), id + '.json');
}
function formPath(dir, userId) {
  if (!snowflake(userId)) throw problem('STATE_INVALID');
  return path.join(dir, 'giveaways', 'forms', userId + '.json');
}
function timestamp(value) { return Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000; }
function administrator(interaction, guild) {
  return interaction.user.id === guild.ownerId || interaction.memberPermissions?.has(P.Administrator) === true;
}
function parseDuration(value) {
  const match = typeof value === 'string' && /^([1-9][0-9]{0,4})\s*([mhd]?)$/i.exec(value.trim());
  if (!match) throw problem('FORM_INVALID');
  const duration = Number(match[1]) * ({ m: 60_000, h: 3600_000, d: 86400_000 }[match[2].toLowerCase() || 'm']);
  if (!Number.isSafeInteger(duration) || duration < MIN_DURATION || duration > MAX_DURATION) throw problem('FORM_INVALID');
  return duration;
}
function drawWinners(ids, count, randomInt = crypto.randomInt) {
  if (!Array.isArray(ids) || ids.some(id => !snowflake(id)) || new Set(ids).size !== ids.length ||
      !Number.isInteger(count) || count < 1 || count > 10) throw problem('DRAW_INVALID');
  const pool = [...ids].sort();
  const winners = [];
  while (pool.length && winners.length < count) {
    const choice = randomInt(pool.length);
    if (!Number.isInteger(choice) || choice < 0 || choice >= pool.length) throw problem('DRAW_INVALID');
    winners.push(pool[choice]);
    pool[choice] = pool[pool.length - 1];
    pool.pop();
  }
  return winners;
}
function validateState(state) {
  if (!object(state) || state.schema !== 1 || state.version !== VERSION ||
      !snowflake(state.guildId) || !snowflake(state.channelId) || !object(state.records) || !object(state.active) ||
      Object.keys(state.records).length > MAX_RECORDS || Object.keys(state.active).length > MAX_ACTIVE ||
      (state.scanAfter !== null && !nonce(state.scanAfter)) ||
      (state.integrityAfter !== undefined && state.integrityAfter !== null && !nonce(state.integrityAfter))) throw problem('STATE_INVALID');
  for (const [id, meta] of Object.entries(state.records)) {
    if (!nonce(id) || !object(meta) || !snowflake(meta.hostId) || !timestamp(meta.createdAt) || !timestamp(meta.endsAt)) throw problem('STATE_INVALID');
    if (Object.hasOwn(meta, 'queued') && (typeof meta.queued !== 'boolean' || meta.queued !== (state.active[id] === true))) throw problem('STATE_INVALID');
  }
  for (const [id, value] of Object.entries(state.active)) if (value !== true || !Object.hasOwn(state.records, id)) throw problem('STATE_INVALID');
  return state;
}
function validateRecord(record, id, state) {
  if (!object(record) || record.schema !== 1 || record.version !== VERSION || record.nonce !== id || !nonce(id) ||
      record.guildId !== state.guildId || record.channelId !== state.channelId || !snowflake(record.sourceMessageId) ||
      !snowflake(record.hostId) || !snowflake(record.createdInteractionId) || !timestamp(record.createdAt) || !timestamp(record.endsAt) ||
      record.endsAt - record.createdAt < MIN_DURATION || record.endsAt - record.createdAt > MAX_DURATION ||
      typeof record.prize !== 'string' || !record.prize.trim() || record.prize.length > LIMITS.prize ||
      typeof record.details !== 'string' || record.details.length > LIMITS.details ||
      !Number.isInteger(record.winnerCount) || record.winnerCount < 1 || record.winnerCount > 10 ||
      !['open', 'ended', 'cancelled'].includes(record.status) || !object(record.entries) || Object.keys(record.entries).length > MAX_ENTRIES ||
      !Array.isArray(record.winners) || record.winners.length > record.winnerCount || record.winners.some(id => !snowflake(id)) ||
      new Set(record.winners).size !== record.winners.length ||
      (record.messageId !== null && !snowflake(record.messageId)) || typeof record.messageAttempted !== 'boolean' ||
      (record.messageId && !record.messageAttempted) || typeof record.unavailable !== 'boolean' ||
      (record.unavailable && !record.messageId) || !Number.isSafeInteger(record.revision) || record.revision < 0 ||
      (record.renderedRevision !== null && (!Number.isSafeInteger(record.renderedRevision) || record.renderedRevision < 0 || record.renderedRevision > record.revision)) ||
      (record.renderHash !== null && (typeof record.renderHash !== 'string' || !/^[a-f0-9]{64}$/.test(record.renderHash))) ||
      (record.uiVersion !== null && (typeof record.uiVersion !== 'string' || !/^[a-z0-9-]{1,80}$/.test(record.uiVersion))) ||
      (record.finalizedAt !== null && !timestamp(record.finalizedAt)) || (record.finalizedBy !== null && !snowflake(record.finalizedBy)) ||
      (record.finalInteractionId !== null && !snowflake(record.finalInteractionId)) ||
      typeof record.cancelReason !== 'string' || record.cancelReason.length > LIMITS.reason) throw problem('STATE_INVALID');
  for (const [userId, entry] of Object.entries(record.entries)) {
    if (!snowflake(userId) || !object(entry) || typeof entry.entered !== 'boolean' ||
        !snowflake(entry.interactionId) || !timestamp(entry.updatedAt)) throw problem('STATE_INVALID');
  }
  const entrants = Object.keys(record.entries).filter(userId => record.entries[userId].entered);
  if (record.winners.some(userId => !entrants.includes(userId))) throw problem('STATE_INVALID');
  if (record.status === 'open' && (record.finalizedAt !== null || record.finalizedBy !== null || record.finalInteractionId !== null || record.winners.length || record.cancelReason)) throw problem('STATE_INVALID');
  if (record.status !== 'open' && (record.finalizedAt === null || record.finalizedBy === null)) throw problem('STATE_INVALID');
  if (record.status === 'ended' && (record.winners.length !== Math.min(record.winnerCount, entrants.length) || record.cancelReason)) throw problem('STATE_INVALID');
  if (record.status === 'cancelled' && (record.winners.length || !record.cancelReason.trim())) throw problem('STATE_INVALID');
  const meta = state.records[id];
  if (meta && (meta.hostId !== record.hostId || meta.createdAt !== record.createdAt || meta.endsAt !== record.endsAt)) throw problem('STATE_INVALID');
  if (meta && !state.active[id] && record.status === 'open' && !record.unavailable) throw problem('STATE_INVALID');
  return record;
}
async function bound(client, dir, allowMissing = false) {
  const context = await loadLayout(client, dir);
  if (!snowflake(context.layout.channelIds.giveaways)) throw problem('LAYOUT_PENDING');
  const raw = await readJson(indexPath(dir), 512 * 1024);
  const state = raw === null ? null : validateState(raw);
  if (!state && !allowMissing) throw problem('LAYOUT_PENDING');
  if (state && (state.guildId !== context.guild.id || state.channelId !== context.layout.channelIds.giveaways)) throw problem('GUILD_BINDING_CONFLICT');
  return { ...context, state };
}
async function readRecord(dir, id, state) {
  const record = await readJson(recordPath(dir, id), MAX_RECORD_BYTES);
  return validateRecord(record, id, state);
}
const saveRecord = (dir, record) => writeJson(recordPath(dir, record.nonce), record);
async function recordNames(dir) {
  let directory;
  try { directory = await fs.opendir(recordsPath(dir)); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const names = []; let entries = 0;
  for await (const entry of directory) {
    if (++entries > MAX_RECORDS * 2) throw problem('STATE_INVALID');
    if (entry.isFile() && /^[a-f0-9]{24}\.json$/.test(entry.name)) names.push(entry.name.slice(0, -5));
    else if (!entry.isFile() || !/^[a-f0-9]{24}\.json\.[a-f0-9]{24}\.tmp$/.test(entry.name)) throw problem('STATE_INVALID');
    if (names.length > MAX_RECORDS) throw problem('GIVEAWAY_CAPACITY');
  }
  return names.sort();
}
function indexRecord(state, record) {
  if (Object.keys(state.records).length >= MAX_RECORDS) throw problem('GIVEAWAY_CAPACITY');
  const queued = !record.unavailable && (record.status === 'open' || !!needsRender(record));
  if (queued && Object.keys(state.active).length >= MAX_ACTIVE) throw problem('GIVEAWAY_LIMIT');
  state.records[record.nonce] = { hostId: record.hostId, createdAt: record.createdAt, endsAt: record.endsAt, queued };
  if (queued) state.active[record.nonce] = true;
}
const uncheckedRecords = state => Object.values(state.records).filter(meta => !Object.hasOwn(meta, 'queued')).length;
async function assertCreationReady(dir, state) {
  if (uncheckedRecords(state) || (await recordNames(dir)).some(id => !Object.hasOwn(state.records, id))) throw problem('INTEGRITY_CHECK_PENDING');
}
async function auditRecord(dir, id, state, budget) {
  let file;
  try {
    // Keep the same opened file across stat/read: normal writers atomically
    // replace the path, so a concurrent terminal transition stays coherent.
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
  // The state queue is held, but this pass never acquires a record queue or
  // calls Discord. Record-first terminal writes remain valid while their
  // queue reservation waits for releaseActive. Legacy evidence goes first;
  // subsequent passes keep checking archived files through the saved cursor.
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
  // No write occurs until the entire selected batch passes. A contradictory
  // existing index is never repaired by inventing an active reservation.
  validateState(state);
  return orphans.length - recovered + uncheckedRecords(state);
}
async function initialize(client, dir) {
  return lock(stateLock(dir), async () => {
    const context = await bound(client, dir, true);
    let { state } = context;
    if (!state) {
      if ((await recordNames(dir)).length || await readJson(path.join(dir, 'giveaways-panel.json'), 32768)) throw problem('STATE_INVALID');
      state = { schema: 1, version: VERSION, guildId: context.guild.id, channelId: context.layout.channelIds.giveaways,
        records: {}, active: {}, scanAfter: null, integrityAfter: null };
      await writeJson(indexPath(dir), state);
      return { state, integrityRemaining: 0 };
    }
    const integrityRemaining = await auditRecords(dir, state);
    await writeJson(indexPath(dir), state);
    return { state, integrityRemaining };
  });
}
async function releaseActive(dir, client, id) {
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
  const panel = await readJson(path.join(dir, 'giveaways-panel.json'), 32768);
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
function recordSource(record, interaction, botId) {
  if (record.unavailable) throw problem('MESSAGE_UNAVAILABLE');
  if (!record.messageId || record.messageId !== interaction.message?.id || record.guildId !== interaction.guildId ||
      record.channelId !== interaction.channelId || !isOwnedMessage(interaction.message, botId, giveawayCardIds(record.nonce))) throw problem('FORM_INVALID');
}
function assertSurface(surface, binding, botId) {
  const { channel, guild, me } = surface;
  if (guild.id !== binding.guildId || channel.guildId !== binding.guildId || channel.id !== binding.channelId ||
      surface.botId !== botId) throw problem('GUILD_BINDING_CONFLICT');
  // The preceding REST read establishes the source. Gateway removal or SDK
  // instance replacement can only invalidate it, never authorize a new one.
  if (typeof guild.channels?.cache?.get !== 'function' || guild.channels.cache.get(binding.channelId) !== channel) {
    throw problem('CHANNEL_STATE_UNCERTAIN');
  }
  if (![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) throw problem('CHANNEL_TYPE_CONFLICT');
  if (guild.available === false || channel.viewable === false || (BigInt(channel.flags?.bitfield || 0) & (1n << 17n)) ||
      channel.permissionsFor(guild.roles.everyone)?.has(P.ViewChannel) !== true) throw problem('PRIVATE_CHANNEL_CONFLICT');
  if (![P.ViewChannel, P.SendMessages, P.ReadMessageHistory].every(bit => channel.permissionsFor(me)?.has(bit) === true)) {
    throw problem('MISSING_PERMISSIONS');
  }
}
async function freshSurface(client, dir, binding, botId) {
  const surface = await getPublicChannel(client, dir, 'giveaways');
  assertSurface(surface, binding, botId);
  return surface;
}
function cancellationRecord(interaction) {
  // The legacy modal ID contains only its form nonce. Its exact original bot
  // card also carries the record nonce, so reserve that record's queue before
  // awaiting the ACK or reading the form. The saved actor/source/form binding
  // is checked again inside the queue; these controls never authorize an action.
  const candidates = componentIds(interaction.message).filter(id => id.startsWith(IDS.cancel));
  if (candidates.length !== 1) return null;
  const id = candidates[0].slice(IDS.cancel.length);
  return nonce(id) && isOwnedMessage(interaction.message, interaction.client.user.id, giveawayCardIds(id)) ? id : null;
}
function validateForm(form, interaction, id, options) {
  if (!object(form) || form.schema !== 1 || form.nonce !== id || !nonce(id) ||
      !['create', 'cancel'].includes(form.kind) || form.userId !== interaction.user.id || form.guildId !== interaction.guildId ||
      form.channelId !== interaction.channelId || form.sourceMessageId !== interaction.message?.id ||
      !timestamp(form.expiresAt) || (form.kind === 'create' ? form.recordNonce !== null : !nonce(form.recordNonce)) ||
      form.usedAt !== null) throw problem('FORM_INVALID');
  if (form.expiresAt <= now(options)) throw problem('FORM_EXPIRED');
  return form;
}
async function openForm(dir, interaction, kind, options, recordNonce = null) {
  let form;
  await lock(formLock(dir, interaction.user.id), async () => {
    const context = kind === 'create' ? await panelSource(dir, interaction) : await bound(interaction.client, dir);
    if (!administrator(interaction, context.guild)) throw problem('ACTION_FORBIDDEN');
    if (kind === 'cancel') {
      if (!context.state.active[recordNonce]) throw problem('GIVEAWAY_CLOSED');
      const record = await readRecord(dir, recordNonce, context.state);
      recordSource(record, interaction, context.botId);
      if (record.status !== 'open' || record.endsAt <= now(options)) throw problem('GIVEAWAY_CLOSED');
    }
    form = { schema: 1, nonce: crypto.randomBytes(12).toString('hex'), kind, recordNonce,
      userId: interaction.user.id, guildId: interaction.guildId, channelId: interaction.channelId,
      sourceMessageId: interaction.message.id, expiresAt: now(options) + FORM_TTL, usedAt: null };
    await writeJson(formPath(dir, interaction.user.id), form);
  });
  // Let the caller track whether the initial modal response was attempted;
  // an uncertain response must never be followed by another initial reply.
  return form;
}
function createFields(interaction) {
  const values = {};
  for (const key of ['prize', 'duration', 'winners', 'details']) {
    let value;
    try { value = interaction.fields.getTextInputValue(key); }
    catch { throw problem('FORM_INVALID'); }
    if (typeof value !== 'string' || value.length > LIMITS[key] || (key !== 'details' && !value.trim())) throw problem('FORM_INVALID');
    values[key] = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '').trim();
  }
  if (!values.prize || !/^(?:[1-9]|10)$/.test(values.winners)) throw problem('FORM_INVALID');
  return { prize: values.prize, details: values.details, duration: parseDuration(values.duration), winnerCount: Number(values.winners) };
}
async function createGiveaway(dir, interaction, formId, options) {
  const fields = createFields(interaction);
  const source = await panelSource(dir, interaction);
  const initialForm = validateForm(await readJson(formPath(dir, interaction.user.id), 4096), interaction, formId, options);
  if (initialForm.kind !== 'create') throw problem('FORM_INVALID');
  const existing = await readJson(recordPath(dir, formId), MAX_RECORD_BYTES);
  if (existing) {
    validateRecord(existing, formId, source.state);
    if (existing.hostId !== interaction.user.id || existing.sourceMessageId !== initialForm.sourceMessageId) throw problem('FORM_INVALID');
  }
  const { botId } = source;
  const { channel } = await freshSurface(interaction.client, dir, source.state, botId);
  await fetchOwnedMessage(channel, interaction.message.id, botId, PANEL_IDS);
  let authority;
  if (!existing) {
    if (!administrator(interaction, source.guild)) throw problem('ACTION_FORBIDDEN');
    // Keep remote authority reads outside form/state locks. Opening a new
    // native modal must not wait behind a previous submission's network call.
    authority = await assertCurrentAdministrator(source.guild, interaction.user.id);
    const refreshed = await freshSurface(interaction.client, dir, source.state, botId);
    await fetchOwnedMessage(refreshed.channel, interaction.message.id, botId, PANEL_IDS);
  }
  const surface = await freshSurface(interaction.client, dir, source.state, botId);
  const record = await lock(formLock(dir, interaction.user.id), () => lock(stateLock(dir), async () => {
    const { state } = await panelSource(dir, interaction);
    const form = validateForm(await readJson(formPath(dir, interaction.user.id), 4096), interaction, formId, options);
    if (form.kind !== 'create') throw problem('FORM_INVALID');
    // Keep the native-modal queue local. Notice known gateway permission
    // changes during its filesystem reads without adding a network wait here.
    assertSurface(surface, state, botId);
    if (existing && !state.records[formId]) indexRecord(state, await readRecord(dir, formId, state));
    let record;
    if (state.records[formId]) {
      record = await readRecord(dir, formId, state);
      if (record.hostId !== interaction.user.id || record.sourceMessageId !== form.sourceMessageId) throw problem('FORM_INVALID');
    } else {
      if (existing) throw problem('STATE_INVALID');
      if (Object.keys(state.active).length >= MAX_ACTIVE) throw problem('GIVEAWAY_LIMIT');
      if (Object.keys(state.records).length >= MAX_RECORDS) throw problem('GIVEAWAY_CAPACITY');
      await assertCreationReady(dir, state);
      assertSurface(surface, state, botId);
      if (Object.values(state.records).some(meta => meta.hostId === interaction.user.id && meta.createdAt + CREATE_COOLDOWN > now(options))) throw problem('GIVEAWAY_COOLDOWN');
      const createdAt = now(options);
      record = { schema: 1, version: VERSION, nonce: formId, guildId: state.guildId, channelId: state.channelId,
        sourceMessageId: form.sourceMessageId, hostId: interaction.user.id, createdInteractionId: interaction.id,
        createdAt, endsAt: createdAt + fields.duration, prize: fields.prize, details: fields.details, winnerCount: fields.winnerCount,
        status: 'open', entries: {}, winners: [], finalizedAt: null, finalizedBy: null, finalInteractionId: null, cancelReason: '',
        messageId: null, messageAttempted: false, unavailable: false, revision: 0, renderedRevision: null, renderHash: null, uiVersion: null };
      validateRecord(record, formId, state);
      authority.assertCurrent();
      await saveRecord(dir, record);
      state.records[formId] = { hostId: record.hostId, createdAt, endsAt: record.endsAt, queued: true };
      state.active[formId] = true;
    }
    await writeJson(indexPath(dir), state);
    form.usedAt = now(options);
    await writeJson(formPath(dir, interaction.user.id), form);
    return record;
  }));
  try {
    const posted = await resumeRecord(dir, interaction.client, record.nonce, options);
    const text = posted.unavailable ? 'The saved giveaway’s original message is no longer available.'
      : posted.status !== 'open' ? 'This saved giveaway is already closed. Its outcome is preserved.'
        : 'Your giveaway is ready. Members can enter from its public card.';
    await answer(interaction, text, posted);
  } catch { await answer(interaction, 'The giveaway is saved. Publishing is still being checked; use Active Giveaways before creating another one.'); }
}
function needsRender(record, hash) {
  return !record.unavailable && (!record.messageId || record.renderedRevision !== record.revision || record.uiVersion !== VERSION || (hash && record.renderHash !== hash));
}
function payloadFor(record, options) {
  const payload = buildGiveawayCard({ giveaway: record, emojiIds: options.emojiIds || {} });
  return { payload, hash: crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex') };
}
async function markUnavailable(dir, client, record, error) {
  if (error?.code === 'MESSAGE_UNAVAILABLE' && record.messageId) {
    record.unavailable = true;
    await saveRecord(dir, record);
    await releaseActive(dir, client, record.nonce);
  }
  throw error;
}
async function finishRecord(dir, record, actorId, interactionId, options, cancelReason = null) {
  if (record.status !== 'open') return false;
  record.status = cancelReason === null ? 'ended' : 'cancelled';
  record.finalizedAt = now(options);
  record.finalizedBy = actorId;
  record.finalInteractionId = interactionId;
  record.cancelReason = cancelReason || '';
  record.winners = cancelReason === null
    ? drawWinners(Object.keys(record.entries).filter(id => record.entries[id].entered), record.winnerCount) : [];
  record.revision++;
  // The result is committed before the public card changes. No retry redraws.
  await saveRecord(dir, record);
  return true;
}
async function renderRecord(dir, client, record, message, botId, options) {
  const { payload, hash } = payloadFor(record, options);
  if (!needsRender(record, hash)) return false;
  // Entry/result persistence can outlive the source check. Keep its saved
  // outcome, but do not edit a destination whose current binding changed.
  await freshSurface(client, dir, record, botId);
  if (message.id !== record.messageId || !isOwnedMessage(message, botId, giveawayCardIds(record.nonce))) throw problem('MESSAGE_CONFLICT');
  const edited = await message.edit(payload);
  if (edited.id !== record.messageId || !isOwnedMessage(edited, botId, giveawayCardIds(record.nonce))) throw problem('MESSAGE_CONFLICT');
  record.renderedRevision = record.revision;
  record.renderHash = hash;
  record.uiVersion = VERSION;
  await saveRecord(dir, record);
  return true;
}
async function resumeRecord(dir, client, id, options) {
  return lock(recordLock(dir, id), async () => {
    const { state, guild, botId } = await bound(client, dir);
    options = { ...options, emojiIds: await readEmojiIds(dir, guild) };
    if (!state.records[id]) throw problem('STATE_INVALID');
    const record = await readRecord(dir, id, state);
    if (record.unavailable) { await releaseActive(dir, client, id); return record; }
    const { channel } = await freshSurface(client, dir, record, botId);
    let message;
    try {
      message = record.messageId ? await fetchOwnedMessage(channel, record.messageId, botId, giveawayCardIds(id))
        : record.messageAttempted ? await findOwnedMessage(channel, botId, giveawayCardIds(id)) : null;
    } catch (error) { return markUnavailable(dir, client, record, error); }
    if (message && !record.messageId) {
      record.messageId = message.id;
      record.messageAttempted = true;
      await saveRecord(dir, record);
    }
    if (!message) {
      if (record.messageAttempted) throw problem('MESSAGE_CREATE_UNCERTAIN');
      if (record.endsAt <= now(options)) {
        await finishRecord(dir, record, botId, null, options, 'Publishing did not complete before the entry deadline.');
        await releaseActive(dir, client, id);
        return record;
      }
      record.messageAttempted = true;
      await saveRecord(dir, record);
      const { payload, hash } = payloadFor(record, options);
      let sendStarted = false;
      try {
        const current = await freshSurface(client, dir, record, botId);
        if (record.endsAt <= now(options)) {
          record.messageAttempted = false;
          await finishRecord(dir, record, botId, null, options, 'Publishing did not complete before the entry deadline.');
          await releaseActive(dir, client, id);
          return record;
        }
        sendStarted = true;
        message = await current.channel.send({ ...payload, nonce: id, enforceNonce: true });
      }
      catch (error) {
        // A failed preflight proves this attempt never reached POST. An
        // uncertain send stays pending even if the channel later changes.
        if (!sendStarted || [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(error?.status)) {
          record.messageAttempted = false;
          await saveRecord(dir, record);
        }
        throw error;
      }
      if (!isOwnedMessage(message, botId, giveawayCardIds(id))) throw problem('MESSAGE_CONFLICT');
      record.messageId = message.id;
      record.renderedRevision = record.revision;
      record.renderHash = hash;
      record.uiVersion = VERSION;
      await saveRecord(dir, record);
    }
    if (record.status === 'open' && record.endsAt <= now(options)) await finishRecord(dir, record, botId, null, options);
    await renderRecord(dir, client, record, message, botId, options);
    if (record.status !== 'open') await releaseActive(dir, client, id);
    return record;
  });
}
async function changeEntry(dir, interaction, id, action, options, acknowledgement) {
  return lock(recordLock(dir, id), async () => {
    const ack = await acknowledgement;
    if (!ack.ok) throw ack.error;
    const { state, guild, botId } = await bound(interaction.client, dir);
    options = { ...options, emojiIds: await readEmojiIds(dir, guild) };
    if (!state.records[id]) throw problem('FORM_INVALID');
    const record = await readRecord(dir, id, state);
    recordSource(record, interaction, botId);
    const { channel } = await freshSurface(interaction.client, dir, record, botId);
    let message;
    try { message = await fetchOwnedMessage(channel, record.messageId, botId, giveawayCardIds(id)); }
    catch (error) { return markUnavailable(dir, interaction.client, record, error); }
    await freshSurface(interaction.client, dir, record, botId);
    let response;
    if (record.status !== 'open') response = 'This giveaway is closed. Its saved result will not be drawn again.';
    else if (record.endsAt <= now(options) || action === 'end') {
      let authority;
      if (action === 'end' && record.endsAt > now(options)) {
        if (!administrator(interaction, guild)) throw problem('ACTION_FORBIDDEN');
        authority = await assertCurrentAdministrator(guild, interaction.user.id);
        const refreshed = await freshSurface(interaction.client, dir, record, botId);
        try { message = await fetchOwnedMessage(refreshed.channel, record.messageId, botId, giveawayCardIds(id)); }
        catch (error) { return markUnavailable(dir, interaction.client, record, error); }
        await freshSurface(interaction.client, dir, record, botId);
      }
      const manual = action === 'end' && record.endsAt > now(options);
      if (manual) {
        if (!authority) throw problem('ADMIN_STATE_UNCERTAIN');
        authority.assertCurrent();
      }
      await finishRecord(dir, record, manual ? interaction.user.id : botId, manual ? interaction.id : null, options);
      response = manual ? 'The giveaway has ended. Its winners are saved.' : 'The entry deadline has passed. The draw has now been completed.';
    } else {
      const previous = record.entries[interaction.user.id];
      if (previous && BigInt(interaction.id) <= BigInt(previous.interactionId)) response = 'That entry action was already handled. Your saved entry has not changed.';
      else {
        if (!previous && Object.keys(record.entries).length >= MAX_ENTRIES) throw problem('GIVEAWAY_CAPACITY');
        const entered = action === 'enter';
        const changed = previous?.entered !== entered;
        record.entries[interaction.user.id] = { entered, interactionId: interaction.id, updatedAt: now(options) };
        if (changed) record.revision++;
        await saveRecord(dir, record);
        response = entered ? 'You are entered! One entry is saved for you.' : 'You have left this giveaway.';
      }
    }
    try { await renderRecord(dir, interaction.client, record, message, botId, options); }
    catch { await answer(interaction, response + ' The public card is still refreshing.', record); return; }
    if (record.status !== 'open') await releaseActive(dir, interaction.client, id);
    await answer(interaction, response, record);
  });
}
async function cancelGiveaway(dir, interaction, recordId, formId, options, acknowledgement) {
  await lock(recordLock(dir, recordId), async () => {
    const ack = await acknowledgement; if (!ack.ok) throw ack.error;
    const { state, guild, botId } = await bound(interaction.client, dir);
    options = { ...options, emojiIds: await readEmojiIds(dir, guild) };
    const form = validateForm(await readJson(formPath(dir, interaction.user.id), 4096), interaction, formId, options);
    if (form.kind !== 'cancel' || form.recordNonce !== recordId || !state.records[form.recordNonce]) throw problem('FORM_INVALID');
    const record = await readRecord(dir, form.recordNonce, state);
    recordSource(record, interaction, botId);
    if (record.status !== 'open') throw problem('GIVEAWAY_CLOSED');
    const reason = interaction.fields.getTextInputValue('reason');
    if (typeof reason !== 'string' || !reason.trim() || reason.length > LIMITS.reason) throw problem('FORM_INVALID');
    const { channel } = await freshSurface(interaction.client, dir, record, botId);
    let message;
    try { message = await fetchOwnedMessage(channel, record.messageId, botId, giveawayCardIds(record.nonce)); }
    catch (error) { return markUnavailable(dir, interaction.client, record, error); }
    let surface = await freshSurface(interaction.client, dir, record, botId);
    let authority;
    if (record.endsAt > now(options)) {
      if (!administrator(interaction, guild)) throw problem('ACTION_FORBIDDEN');
      authority = await assertCurrentAdministrator(guild, interaction.user.id);
      const refreshed = await freshSurface(interaction.client, dir, record, botId);
      try { message = await fetchOwnedMessage(refreshed.channel, record.messageId, botId, giveawayCardIds(record.nonce)); }
      catch (error) { return markUnavailable(dir, interaction.client, record, error); }
      surface = await freshSurface(interaction.client, dir, record, botId);
    }
    await lock(formLock(dir, interaction.user.id), async () => {
      // Recheck the form after remote reads. A new modal supersedes the old
      // one, and a cancellation must never replace a now-due natural draw.
      const current = validateForm(await readJson(formPath(dir, interaction.user.id), 4096), interaction, formId, options);
      if (current.kind !== 'cancel' || current.recordNonce !== recordId) throw problem('FORM_INVALID');
      assertSurface(surface, record, botId);
      if (record.endsAt <= now(options)) await finishRecord(dir, record, botId, null, options);
      else {
        if (!authority) throw problem('ADMIN_STATE_UNCERTAIN');
        authority.assertCurrent();
        await finishRecord(dir, record, interaction.user.id, interaction.id, options, reason.trim());
      }
      current.usedAt = now(options);
      await writeJson(formPath(dir, interaction.user.id), current);
    });
    const response = record.status === 'cancelled' ? 'The giveaway was cancelled with your public reason. Nobody was drawn.'
      : 'The entry deadline has passed. The draw has now been completed; it was not cancelled.';
    try { await renderRecord(dir, interaction.client, record, message, botId, options); }
    catch { await answer(interaction, response + ' The public card is still refreshing.', record); return; }
    await releaseActive(dir, interaction.client, record.nonce);
    await answer(interaction, response, record);
  });
}
function giveawayHistory(interaction, options) {
  const dir = dataDirectory(options);
  return { ...options, dataDir: dir, feature: 'giveaways', pageSize: 5, initialFilter: 'active',
    filters: [{ value: 'active', label: 'Active Giveaways', description: 'Open, preparing and drawing giveaways.' },
      { value: 'results', label: 'Saved Results', description: 'Completed draws and cancellations.' }],
    async bind() {
      const context = await panelBinding(interaction.client, dir);
      return { guildId: context.state.guildId, channelId: context.state.channelId, botId: context.botId,
        sourceMessageId: context.panel.messageId, sourceIds: PANEL_IDS, context };
    },
    async list({ filter, binding }) {
      const { state } = binding.context;
      const unfinished = new Set();
      for (const id of Object.keys(state.active)) {
        const record = await readRecord(dir, id, state);
        if (!record.unavailable && record.status === 'open') {
          unfinished.add(id);
        }
      }
      return Object.entries(state.records).filter(([id]) => filter === 'active' ? unfinished.has(id) : !unfinished.has(id))
        .sort((a, b) => b[1].createdAt - a[1].createdAt || b[0].localeCompare(a[0])).map(([id]) => id);
    },
    async render({ ids, filter, binding }) {
      const { state, guild } = binding.context;
      const { channel, botId } = await getPublicChannel(interaction.client, dir, 'giveaways');
      const records = [];
      for (const id of ids) {
        const record = await readRecord(dir, id, state);
        let historyAvailability = record.unavailable ? 'unavailable' : record.messageId ? 'visible' : 'pending';
        if (historyAvailability === 'visible') {
          try { await fetchOwnedMessage(channel, record.messageId, botId, giveawayCardIds(id)); }
          catch (error) { if (error?.code === 'MESSAGE_UNAVAILABLE') historyAvailability = 'unavailable'; else throw error; }
        }
        records.push({ ...record, historyAvailability, historyDrawingPending: record.status === 'open' && record.endsAt <= now(options) });
      }
      return buildGiveawayHistory({ records, filter, emojiIds: await readEmojiIds(dir, guild) });
    } };
}
async function editPrivate(interaction, payload) { payload.flags = MessageFlags.IsComponentsV2; await interaction.editReply(payload); }
async function answer(interaction, text, record) {
  const payload = buildGiveawayStatus(text, record);
  if (interaction.deferred) await editPrivate(interaction, payload);
  else await interaction.reply(payload);
}
async function provisionGiveaways(client, options = {}) {
  const dir = dataDirectory(options);
  return lock(dir + ':giveaways-provision', async () => {
    const result = { status: 'pending', version: VERSION, guildId: null, created: false, updated: false, completed: 0 };
    try {
      const { state, integrityRemaining } = await initialize(client, dir);
      result.integrityRemaining = integrityRemaining;
      options = { ...options, emojiIds: await readEmojiIds(dir, client.guilds.cache.get(state.guildId)) };
      result.guildId = state.guildId;
      try {
        Object.assign(result, await ensurePublicPanel(client, { ...options, dataDir: dir, feature: 'giveaways-panel',
          channelKey: 'giveaways', version: VERSION, payload: buildGiveawayPanel(options), expectedIds: PANEL_IDS }));
      } catch (error) { result.code = safeCode(error, EXTRA_CODES); }
      const active = Object.keys(state.active).sort();
      const ordered = [...active.filter(id => !state.scanAfter || id > state.scanAfter), ...active.filter(id => state.scanAfter && id <= state.scanAfter)];
      let attempts = 0;
      let last = state.scanAfter;
      for (const id of ordered) {
        last = id;
        try {
          const record = await readRecord(dir, id, state);
          const { hash } = payloadFor(record, options);
          if (record.unavailable || record.status !== 'open' || record.endsAt <= now(options) || needsRender(record, hash)) {
            attempts++;
            const recovered = await resumeRecord(dir, client, id, options);
            if (recovered.status !== 'open') result.completed++;
            result.updated = true;
          }
        } catch (error) { if (error?.code !== 'MESSAGE_UNAVAILABLE') result.code ||= safeCode(error, EXTRA_CODES); }
        if (attempts >= 5) break;
      }
      await lock(stateLock(dir), async () => {
        const { state: current } = await bound(client, dir);
        current.scanAfter = last;
        await writeJson(indexPath(dir), current);
      });
      if (integrityRemaining) result.code ||= 'INTEGRITY_CHECK_PENDING';
      result.status = result.code ? 'pending' : 'complete';
    } catch (error) { result.status = 'pending'; result.code ||= safeCode(error, EXTRA_CODES); }
    await writeJson(path.join(dir, 'giveaways-status.json'), { ...result, updatedAt: new Date(now(options)).toISOString() }).catch(() => {});
    return result;
  });
}
function route(interaction) {
  const id = interaction?.customId;
  if (typeof id !== 'string') return null;
  if (interaction.isButton?.() && PANEL_IDS.includes(id)) return { action: id, panel: true };
  for (const [action, prefix, type] of [
    ['form', IDS.form, 'isModalSubmit'], ['enter', IDS.enter, 'isButton'], ['leave', IDS.leave, 'isButton'],
    ['end', IDS.end, 'isButton'], ['cancel', IDS.cancel, 'isButton'],
  ]) if (interaction[type]?.() && id.startsWith(prefix) && nonce(id.slice(prefix.length))) return { action, id: id.slice(prefix.length) };
  return null;
}
async function handleGiveawayInteraction(interaction, options = {}) {
  if (historyAction('giveaways', interaction)) return handleCommunityHistoryInteraction(interaction, giveawayHistory(interaction, options));
  const selected = route(interaction);
  if (!selected || ![interaction.id, interaction.guildId, interaction.channelId, interaction.user?.id, interaction.client?.user?.id].every(snowflake) ||
      interaction.replied || interaction.deferred) return false;
  let acknowledgementStarted = false;
  let acknowledgementConfirmed = false;
  try {
    const dir = dataDirectory(options);
    if (interaction.user.bot) throw problem('ACTION_FORBIDDEN');
    if (selected.action === IDS.active) return openCommunityHistory(interaction, giveawayHistory(interaction, options));
    if (selected.action === IDS.create || selected.action === 'cancel') {
      const kind = selected.action === IDS.create ? 'create' : 'cancel';
      const form = await openForm(dir, interaction, kind, options, kind === 'cancel' ? selected.id : null);
      acknowledgementStarted = true;
      await interaction.showModal(buildGiveawayModal({ nonce: form.nonce, kind }));
      acknowledgementConfirmed = true;
    }
    else {
      acknowledgementStarted = true;
      const acknowledgement = interaction.deferReply({ flags: MessageFlags.Ephemeral })
        .then(() => { acknowledgementConfirmed = true; return { ok: true }; }, error => ({ ok: false, error }));
      if (['enter', 'leave', 'end'].includes(selected.action)) {
        // Reserve event order before awaiting the ACK, while each ACK starts now.
        await changeEntry(dir, interaction, selected.id, selected.action, options, acknowledgement);
        return true;
      }
      if (selected.action === 'form') {
        const recordId = cancellationRecord(interaction);
        if (recordId) {
          await cancelGiveaway(dir, interaction, recordId, selected.id, options, acknowledgement);
          return true;
        }
      }
      const ack = await acknowledgement;
      if (!ack.ok) throw ack.error;
      if (selected.action === IDS.help) {
        const { guild } = await panelSource(dir, interaction);
        await editPrivate(interaction, buildGiveawayHelp({ emojiIds: await readEmojiIds(dir, guild) }));
      }
      else if (selected.action === 'form') {
        const form = validateForm(await readJson(formPath(dir, interaction.user.id), 4096), interaction, selected.id, options);
        if (form.kind === 'create') await createGiveaway(dir, interaction, selected.id, options);
        else throw problem('FORM_INVALID');
      } else throw problem('FORM_INVALID');
    }
  } catch (error) {
    if (acknowledgementStarted && !acknowledgementConfirmed) return true;
    const code = safeCode(error, EXTRA_CODES);
    const text = code === 'ACTION_FORBIDDEN' ? 'Only server administrators can create or manage giveaways. Bots cannot enter.'
      : code === 'ADMIN_REQUIRED' ? 'You no longer have current server administrator access. No new giveaway decision was saved.'
      : code === 'ADMIN_STATE_UNCERTAIN' ? 'Current administrator access could not be verified. No new giveaway decision was saved. Try again from the original card or panel.'
      : ['FORM_INVALID', 'FORM_EXPIRED'].includes(code) ? 'This form is invalid, expired or already used. Use a fresh form. Duration must be 10m–7d, with 1–10 winners.'
      : code === 'GIVEAWAY_CLOSED' ? 'This giveaway is already closed or its entry deadline has passed.'
      : code === 'GIVEAWAY_COOLDOWN' ? 'Please wait one minute between creating giveaways.'
      : code === 'GIVEAWAY_LIMIT' ? 'Ten giveaways are already open or finishing. Wait for one to complete before creating another.'
      : code === 'GIVEAWAY_CAPACITY' ? 'This giveaway system has reached its current capacity. Please ask the team for help.'
      : code === 'INTEGRITY_CHECK_PENDING' ? 'Saved giveaways are being checked after an update. Existing entries and results are preserved. Try creating again shortly; /server-status shows the check progress.'
      : code === 'MESSAGE_UNAVAILABLE' ? 'The original giveaway message is unavailable. It will not be posted again automatically.'
      : 'This action could not finish yet. Saved entries and results are preserved and will be checked again automatically.';
    if (!interaction.replied) await answer(interaction, text).catch(() => {});
  }
  return true;
}

module.exports = { provisionGiveaways, handleGiveawayInteraction, parseDuration, drawWinners };

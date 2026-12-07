'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { ChannelType, PermissionFlagsBits: P, OverwriteType, MessageFlags } = require('discord.js');
const {
  BUG_REPORT_VERSION, BUG_REPORT_IDS: IDS, BUG_REPORT_FIELD_IDS: FIELDS,
  buildBugReportPanel, buildBugReportModal, buildBugReportTicket, buildReportingTips, buildBugReportStatus,
} = require('./bug-report-content.cjs');

const MAX_BYTES = 8 * 1024 * 1024;
const FORM_TTL = 15 * 60 * 1000;
const LIMITS = { title: 100, happened: 1500, steps: 1000, expected: 500 };
const CATEGORY_NAME = 'Bug Reports';
const READ = P.ViewChannel | P.ReadMessageHistory;
const WRITE = P.SendMessages | P.AttachFiles;
const THREADS = P.CreatePublicThreads | P.CreatePrivateThreads | P.SendMessagesInThreads;
const BOT_ALLOW = READ | WRITE | P.ManageChannels;
const REQUIRED = [P.ManageChannels, P.ManageRoles, P.ViewChannel, P.SendMessages, P.ReadMessageHistory,
  P.AttachFiles, P.CreatePublicThreads, P.CreatePrivateThreads, P.SendMessagesInThreads];
const PANEL_IDS = new Set([IDS.report, IDS.mine, IDS.tips, IDS.visitGame]);
const queues = new Map();
const SAFE_CODES = new Set([
  'STATE_INVALID', 'STATE_WRITE_FAILED', 'LAYOUT_PENDING', 'GUILD_BINDING_CONFLICT',
  'SAVED_GUILD_UNAVAILABLE', 'SAVED_CHANNEL_UNAVAILABLE', 'MISSING_PERMISSIONS',
  'PRIVATE_CHANNEL_CONFLICT', 'CHANNEL_STATE_UNCERTAIN', 'CATEGORY_NAME_CONFLICT',
  'CATEGORY_CREATE_UNCERTAIN', 'CHANNEL_CREATE_UNCERTAIN', 'MESSAGE_CREATE_UNCERTAIN',
  'MESSAGE_UNAVAILABLE', 'MESSAGE_CONFLICT', 'HISTORY_UNCERTAIN', 'AMBIGUOUS_EXISTING_MESSAGE',
  'FORM_INVALID', 'FORM_EXPIRED', 'REPORT_LIMIT', 'ATTACHMENT_INVALID', 'ATTACHMENT_TOO_LARGE',
  'ATTACHMENT_DOWNLOAD_FAILED', 'ATTACHMENT_UNAVAILABLE', 'DISCORD_PERMISSION_DENIED',
  'BUG_REPORTS_RETRY_PENDING',
]);
function problem(code) { return Object.assign(new Error(code), { code }); }
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function snowflake(value) { return typeof value === 'string' && /^[0-9]{16,22}$/.test(value); }
function nonce(value) { return typeof value === 'string' && /^[a-f0-9]{24}$/.test(value); }
function randomNonce() { return crypto.randomBytes(12).toString('hex'); }
function hash(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function now(options) {
  const value = (options.now || Date.now)();
  if (!Number.isSafeInteger(value) || value < 0) throw problem('STATE_INVALID');
  return value;
}
function dataDirectory(options) {
  return path.resolve(options.dataDir || process.env.PET_CRACKERS_DATA_DIR ||
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'PetCrackersBot'));
}
function recordPath(dir, id) {
  if (!nonce(id)) throw problem('STATE_INVALID');
  return path.join(dir, 'bug-reports', 'reports', id + '.json');
}
function filesPath(dir, id) {
  if (!nonce(id)) throw problem('STATE_INVALID');
  return path.join(dir, 'bug-reports', 'files', id);
}
async function lock(key, action) {
  const previous = queues.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(action);
  queues.set(key, current);
  try { return await current; }
  finally { if (queues.get(key) === current) queues.delete(key); }
}
async function readJson(filename, max = 256 * 1024) {
  try {
    const stat = await fs.stat(filename);
    if (!stat.isFile() || stat.size > max) throw problem('STATE_INVALID');
    const source = await fs.readFile(filename, 'utf8');
    if (Buffer.byteLength(source) > max) throw problem('STATE_INVALID');
    const value = JSON.parse(source);
    if (!object(value)) throw problem('STATE_INVALID');
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw problem('STATE_INVALID');
  }
}
async function atomic(filename, bytes) {
  await fs.mkdir(path.dirname(filename), { recursive: true, mode: 0o700 });
  const temporary = filename + '.' + randomNonce() + '.tmp';
  try {
    await fs.writeFile(temporary, bytes, { mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try { await fs.rename(temporary, filename); break; }
      catch (error) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 4) throw error;
        await new Promise(resolve => setTimeout(resolve, 25 * 2 ** attempt));
      }
    }
  } finally { await fs.unlink(temporary).catch(() => {}); }
}
async function saveJson(filename, value) {
  try { await atomic(filename, JSON.stringify(value, null, 2) + '\n'); }
  catch { throw problem('STATE_WRITE_FAILED'); }
}
function validIdMap(value) {
  return object(value) && Object.entries(value).every(([key, id]) => /^[a-z][a-z-]{0,40}$/.test(key) && snowflake(id));
}
function validateLayout(value) {
  if (!value) throw problem('LAYOUT_PENDING');
  if (value.schema !== 1 || !snowflake(value.guildId) || !validIdMap(value.categoryIds) ||
      !validIdMap(value.channelIds) || (value.completedVersion !== null && typeof value.completedVersion !== 'string')) throw problem('STATE_INVALID');
  if (!snowflake(value.channelIds['bug-reports'])) throw problem('LAYOUT_PENDING');
  return value;
}
function validateState(state) {
  if (!object(state) || state.schema !== 1 || state.version !== BUG_REPORT_VERSION ||
      !snowflake(state.guildId) || !snowflake(state.channelId) ||
      (state.categoryId !== null && !snowflake(state.categoryId)) || typeof state.categoryAttempted !== 'boolean' ||
      (state.categoryId && !state.categoryAttempted) || !object(state.panel) || !nonce(state.panel.nonce) ||
      (state.panel.messageId !== null && !snowflake(state.panel.messageId)) ||
      typeof state.panel.sendAttempted !== 'boolean' ||
      (state.panel.renderHash !== null && !/^[a-f0-9]{64}$/.test(state.panel.renderHash)) ||
      (state.panel.version !== null && state.panel.version !== BUG_REPORT_VERSION) ||
      !object(state.forms) || !object(state.active) ||
      Object.keys(state.forms).length > 500 || Object.keys(state.active).length > 500) throw problem('STATE_INVALID');
  const activeNonces = new Set();
  for (const [userId, id] of Object.entries(state.active)) {
    if (!snowflake(userId) || !nonce(id) || activeNonces.has(id)) throw problem('STATE_INVALID');
    activeNonces.add(id);
  }
  for (const [userId, form] of Object.entries(state.forms)) {
    if (!snowflake(userId) || !object(form) || !nonce(form.nonce) ||
        !Number.isSafeInteger(form.expiresAt) || !snowflake(form.sourceMessageId)) throw problem('STATE_INVALID');
  }
  return state;
}
async function bound(dir, client) {
  const [raw, layoutRaw] = await Promise.all([
    readJson(path.join(dir, 'bug-reports.json')), readJson(path.join(dir, 'server-layout.json'), 32768),
  ]);
  const layout = validateLayout(layoutRaw);
  const state = raw === null ? null : validateState(raw);
  if (state && (state.guildId !== layout.guildId || state.channelId !== layout.channelIds['bug-reports'])) throw problem('GUILD_BINDING_CONFLICT');
  const guild = client.guilds.cache.get(layout.guildId);
  if (!guild || guild.available === false) throw problem('SAVED_GUILD_UNAVAILABLE');
  if (!snowflake(client.user?.id)) throw problem('STATE_INVALID');
  return { state, layout, guild };
}
async function updateState(dir, client, change) {
  return lock(dir + ':state', async () => {
    const context = await bound(dir, client);
    if (!context.state) throw problem('STATE_INVALID');
    const result = await change(context.state);
    await saveJson(path.join(dir, 'bug-reports.json'), context.state);
    return result;
  });
}
function safeCode(error) {
  if (SAFE_CODES.has(error?.code)) return error.code;
  if (error?.status === 403 || [50001, 50013].includes(Number(error?.code))) return 'DISCORD_PERMISSION_DENIED';
  return 'BUG_REPORTS_RETRY_PENDING';
}
function definitelyRejected(error) {
  // Only an explicit rejection proves this POST had no effect. A transport
  // timeout, HTTP 408, 5xx or malformed success remains uncertain.
  return [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(error?.status);
}
function componentIds(message) {
  const ids = [];
  function walk(component, depth = 0) {
    if (!component || depth > 8) return;
    const value = component.toJSON?.() || component;
    const id = value.custom_id ?? value.customId;
    if (typeof id === 'string') ids.push(id);
    for (const child of value.components || []) walk(child, depth + 1);
    if (value.accessory) walk(value.accessory, depth + 1);
  }
  for (const component of message.components || []) walk(component);
  return ids;
}
function owned(message, botId, reportNonce) {
  if (!message || !snowflake(message.id) || message.author?.id !== botId || message.webhookId || message.webhook_id) return false;
  try {
    const ids = componentIds(message);
    if (reportNonce) return ids.length === 1 && ids[0] === IDS.closePrefix + reportNonce;
    return ids.length === PANEL_IDS.size && new Set(ids).size === PANEL_IDS.size && ids.every(id => PANEL_IDS.has(id));
  } catch { return false; }
}
async function history(channel, botId, reportNonce) {
  let before;
  const found = new Map();
  const seen = new Set();
  for (let page = 0; page < 10; page++) {
    const batch = await channel.messages.fetch({ limit: 100, cache: false, ...(before ? { before } : {}) });
    if (!batch || typeof batch.values !== 'function') throw problem('HISTORY_UNCERTAIN');
    const rows = [...batch.values()];
    if (rows.some(row => !row || !snowflake(row.id) || seen.has(row.id))) throw problem('HISTORY_UNCERTAIN');
    for (const row of rows) {
      seen.add(row.id);
      if (owned(row, botId, reportNonce)) found.set(row.id, row);
    }
    if (found.size > 1) throw problem('AMBIGUOUS_EXISTING_MESSAGE');
    if (rows.length < 100) return found.values().next().value || null;
    const oldest = rows.reduce((id, row) => BigInt(row.id) < BigInt(id) ? row.id : id, rows[0].id);
    if (before && BigInt(oldest) >= BigInt(before)) throw problem('HISTORY_UNCERTAIN');
    before = oldest;
  }
  throw problem('HISTORY_UNCERTAIN');
}
async function permissions(guild) {
  const me = guild.members.me || await guild.members.fetchMe();
  if (!me || !REQUIRED.every(bit => me.permissions?.has(bit))) throw problem('MISSING_PERMISSIONS');
  return me;
}
async function freshChannels(guild, sourceId) {
  const fetched = await guild.channels.fetch();
  if (!fetched || typeof fetched.values !== 'function') throw problem('CHANNEL_STATE_UNCERTAIN');
  const all = new Map();
  for (const channel of fetched.values()) {
    if (!channel || !snowflake(channel.id) || channel.guildId !== guild.id || all.has(channel.id)) throw problem('CHANNEL_STATE_UNCERTAIN');
    all.set(channel.id, channel);
  }
  if (!all.has(sourceId)) throw problem('CHANNEL_STATE_UNCERTAIN');
  return all;
}
function privateOverwrites(guildId, botId, openerId, closed = false) {
  const result = [
    { id: guildId, type: OverwriteType.Role, allow: 0n, deny: P.ViewChannel },
    { id: botId, type: OverwriteType.Member, allow: BOT_ALLOW, deny: 0n },
  ];
  if (openerId) result.push({
    id: openerId, type: OverwriteType.Member,
    allow: READ | (closed ? 0n : WRITE), deny: THREADS | (closed ? WRITE : 0n),
  });
  return result;
}
function privateChannel(channel, guild, botId, openerId, closed = false) {
  if (!channel || channel.guildId !== guild.id || channel.type !== (openerId ? ChannelType.GuildText : ChannelType.GuildCategory)) throw problem('PRIVATE_CHANNEL_CONFLICT');
  const expected = privateOverwrites(guild.id, botId, openerId, closed);
  const actual = channel.permissionOverwrites?.cache;
  if (!actual || actual.size !== expected.length ||
      channel.permissionsFor(guild.roles.everyone)?.has(P.ViewChannel)) throw problem('PRIVATE_CHANNEL_CONFLICT');
  for (const item of expected) {
    const current = actual.get(item.id);
    if (!current || current.type !== item.type || current.allow?.bitfield !== item.allow || current.deny?.bitfield !== item.deny) throw problem('PRIVATE_CHANNEL_CONFLICT');
  }
  const me = guild.members.me;
  if (!me || ![P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.ManageChannels, P.ManageRoles]
    .every(bit => channel.permissionsFor(me)?.has(bit))) throw problem('MISSING_PERMISSIONS');
  return channel;
}
async function ensureCategory(dir, client) {
  return lock(dir + ':category', async () => {
    const { state, guild } = await bound(dir, client);
    await permissions(guild);
    const all = await freshChannels(guild, state.channelId);
    if (state.categoryId) {
      if (!all.has(state.categoryId)) throw problem('SAVED_CHANNEL_UNAVAILABLE');
      return privateChannel(all.get(state.categoryId), guild, client.user.id);
    }
    const matches = [...all.values()].filter(channel => channel.name === CATEGORY_NAME);
    if (matches.length > 1 || (matches.length && !state.categoryAttempted)) throw problem('CATEGORY_NAME_CONFLICT');
    let category;
    if (matches.length) category = privateChannel(matches[0], guild, client.user.id);
    else {
      // Channel creation has no nonce API. After an uncertain attempt, absence
      // never proves that Discord did not create it; wait instead of duplicating.
      if (state.categoryAttempted) throw problem('CATEGORY_CREATE_UNCERTAIN');
      await updateState(dir, client, current => { current.categoryAttempted = true; });
      try {
        category = await guild.channels.create({
          name: CATEGORY_NAME, type: ChannelType.GuildCategory,
          permissionOverwrites: privateOverwrites(guild.id, client.user.id),
          reason: 'Requested private Pet Crackers bug reports',
        });
      } catch (error) {
        if (definitelyRejected(error)) await updateState(dir, client, current => { current.categoryAttempted = false; });
        throw error;
      }
      if (!snowflake(category?.id)) throw problem('CHANNEL_STATE_UNCERTAIN');
      privateChannel(category, guild, client.user.id);
    }
    await updateState(dir, client, current => { current.categoryId = category.id; });
    return category;
  });
}
function attachmentURL(value, id) {
  if (typeof value !== 'string' || value.length > 4096) throw problem('ATTACHMENT_INVALID');
  let url;
  try { url = new URL(value); } catch { throw problem('ATTACHMENT_INVALID'); }
  const parts = url.pathname.split('/');
  if (url.protocol !== 'https:' || !['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname) ||
      url.username || url.password || url.port || url.hash ||
      !['attachments', 'ephemeral-attachments'].includes(parts[1]) || parts.length !== 5 ||
      !snowflake(parts[2]) || parts[3] !== id || !parts[4]) throw problem('ATTACHMENT_INVALID');
  return url.href;
}
function submittedFiles(interaction) {
  const uploaded = interaction.fields.getUploadedFiles(FIELDS.files, false);
  if (uploaded !== null && (!uploaded || typeof uploaded.values !== 'function')) throw problem('ATTACHMENT_INVALID');
  const files = uploaded ? [...uploaded.values()] : [];
  if (files.length > 3) throw problem('ATTACHMENT_TOO_LARGE');
  const ids = new Set();
  let total = 0;
  return files.map((file, index) => {
    if (!file || !snowflake(file.id) || ids.has(file.id) || typeof file.name !== 'string' ||
        !Number.isSafeInteger(file.size) || file.size < 0) throw problem('ATTACHMENT_INVALID');
    ids.add(file.id);
    total += file.size;
    if (total > MAX_BYTES) throw problem('ATTACHMENT_TOO_LARGE');
    const base = file.name.normalize('NFKC').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[._-]+/, '').slice(0, 110) || 'attachment.bin';
    return {
      id: file.id, name: String(index + 1).padStart(2, '0') + '-' + base,
      size: file.size, contentType: typeof file.contentType === 'string' ? file.contentType.slice(0, 100) : null,
      url: attachmentURL(file.url, file.id),
    };
  });
}
function validateReport(report, id) {
  if (!object(report) || report.schema !== 1 || report.version !== BUG_REPORT_VERSION || report.nonce !== id ||
      !nonce(report.nonce) || !snowflake(report.guildId) || !snowflake(report.sourceChannelId) || !snowflake(report.openerId) ||
      !['preparing', 'opening', 'open', 'closing', 'closed', 'rejected'].includes(report.status) ||
      (report.channelId !== null && !snowflake(report.channelId)) || typeof report.channelAttempted !== 'boolean' ||
      (report.messageId !== null && !snowflake(report.messageId)) || typeof report.messageAttempted !== 'boolean' ||
      (report.closeRequestedBy !== null && !snowflake(report.closeRequestedBy)) ||
      typeof report.createdAt !== 'string' || !Number.isFinite(Date.parse(report.createdAt)) ||
      !Array.isArray(report.files) || report.files.length > 3) throw problem('STATE_INVALID');
  for (const [key, limit] of Object.entries(LIMITS)) {
    if (typeof report[key] !== 'string' || (key !== 'expected' && !report[key].trim()) || report[key].length > limit) throw problem('STATE_INVALID');
  }
  let bytes = 0;
  const names = new Set();
  const ids = new Set();
  for (const file of report.files) {
    if (!object(file) || !snowflake(file.id) || ids.has(file.id) ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(file.name) || names.has(file.name) ||
        !Number.isSafeInteger(file.size) || file.size < 0 ||
        (file.contentType !== null && typeof file.contentType !== 'string') ||
        (file.sha256 !== undefined && !/^[a-f0-9]{64}$/.test(file.sha256))) throw problem('STATE_INVALID');
    if (file.url !== undefined) attachmentURL(file.url, file.id);
    names.add(file.name); ids.add(file.id); bytes += file.size;
  }
  if (bytes > MAX_BYTES || (report.messageId && !report.channelId) ||
      (['open', 'closing', 'closed'].includes(report.status) && (!report.messageId || !report.channelId))) throw problem('STATE_INVALID');
  return report;
}
async function reportRecord(dir, id, state) {
  const report = validateReport(await readJson(recordPath(dir, id), 32768), id);
  if (report.guildId !== state.guildId || report.sourceChannelId !== state.channelId) throw problem('GUILD_BINDING_CONFLICT');
  return report;
}
async function saveReport(dir, report) { await saveJson(recordPath(dir, report.nonce), report); }
async function downloadFile(file, fetchImpl) {
  const url = attachmentURL(file.url, file.id);
  let response;
  try {
    response = await fetchImpl(url, { redirect: 'error', credentials: 'omit',
      headers: { Accept: '*/*', 'Accept-Encoding': 'identity' }, signal: AbortSignal.timeout(20000) });
  } catch { throw problem('ATTACHMENT_DOWNLOAD_FAILED'); }
  if (!response || response.status !== 200 || response.redirected || (response.url && response.url !== url)) {
    await response?.body?.cancel?.().catch(() => {});
    if ([403, 404, 410].includes(response?.status)) throw problem('ATTACHMENT_UNAVAILABLE');
    if (response?.redirected || (response?.url && response.url !== url)) throw problem('ATTACHMENT_INVALID');
    throw problem('ATTACHMENT_DOWNLOAD_FAILED');
  }
  const declared = response.headers?.get('content-length');
  const encoding = response.headers?.get('content-encoding')?.trim().toLowerCase();
  // Node fetch transparently decompresses responses. If a CDN ignores our
  // identity preference, its compressed Content-Length is not the decoded file
  // length; the bounded stream and final exact-size check remain authoritative.
  if (declared != null && (!/^\d+$/.test(declared) ||
      ((!encoding || encoding === 'identity') && Number(declared) !== file.size))) {
    await response.body?.cancel?.().catch(() => {});
    throw problem('ATTACHMENT_INVALID');
  }
  if (typeof response.body?.getReader !== 'function') throw problem('ATTACHMENT_INVALID');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) throw problem('ATTACHMENT_INVALID');
      size += value.byteLength;
      if (size > file.size || size > MAX_BYTES) throw problem('ATTACHMENT_TOO_LARGE');
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
  if (size !== file.size) throw problem('ATTACHMENT_INVALID');
  return Buffer.concat(chunks, size);
}
async function prepareFiles(dir, report, options) {
  const uploads = [];
  for (const [index, file] of report.files.entries()) {
    const filename = path.join(filesPath(dir, report.nonce), String(index) + '.bin');
    let bytes;
    if (file.sha256) {
      try {
        const stat = await fs.stat(filename);
        if (!stat.isFile() || stat.size !== file.size || stat.size > MAX_BYTES) throw problem('ATTACHMENT_UNAVAILABLE');
        bytes = await fs.readFile(filename);
        if (hash(bytes) !== file.sha256) throw problem('ATTACHMENT_UNAVAILABLE');
      } catch (error) {
        if (error.code !== 'ENOENT' || !file.url) throw problem('ATTACHMENT_UNAVAILABLE');
      }
    }
    if (!bytes) {
      if (!file.url) throw problem('ATTACHMENT_UNAVAILABLE');
      bytes = await downloadFile(file, options.fetchImpl || globalThis.fetch);
      await atomic(filename, bytes);
      file.sha256 = hash(bytes);
      await saveReport(dir, report);
    }
    uploads.push({ attachment: bytes, name: file.name });
  }
  return uploads;
}
function topic(report) { return 'Pet Crackers bug report ' + report.nonce + ' | opener ' + report.openerId; }
function validateTicketChannel(channel, report, state, guild, botId, closed = false) {
  if (!channel || channel.parentId !== state.categoryId || channel.topic !== topic(report)) throw problem('PRIVATE_CHANNEL_CONFLICT');
  return privateChannel(channel, guild, botId, report.openerId, closed);
}
async function ensureTicket(dir, client, report) {
  await ensureCategory(dir, client);
  const { state, guild } = await bound(dir, client);
  const all = await freshChannels(guild, state.channelId);
  privateChannel(all.get(state.categoryId), guild, client.user.id);
  if (report.channelId) {
    if (!all.has(report.channelId)) throw problem('SAVED_CHANNEL_UNAVAILABLE');
    return validateTicketChannel(all.get(report.channelId), report, state, guild, client.user.id);
  }
  const matches = [...all.values()].filter(channel => channel.topic === topic(report));
  if (matches.length > 1 || (matches.length && !report.channelAttempted)) throw problem('PRIVATE_CHANNEL_CONFLICT');
  let channel;
  if (matches.length) channel = validateTicketChannel(matches[0], report, state, guild, client.user.id);
  else {
    if (report.channelAttempted) throw problem('CHANNEL_CREATE_UNCERTAIN');
    report.channelAttempted = true;
    report.status = 'opening';
    await saveReport(dir, report);
    try {
      channel = await guild.channels.create({
        name: 'bug-' + report.nonce.slice(0, 12), type: ChannelType.GuildText, parent: state.categoryId,
        topic: topic(report), permissionOverwrites: privateOverwrites(guild.id, client.user.id, report.openerId),
        reason: 'Requested private Pet Crackers bug report',
      });
    } catch (error) {
      if (definitelyRejected(error)) {
        report.channelAttempted = false; report.status = 'preparing';
        await saveReport(dir, report);
      }
      throw error;
    }
    if (!snowflake(channel?.id)) throw problem('CHANNEL_STATE_UNCERTAIN');
    validateTicketChannel(channel, report, state, guild, client.user.id);
  }
  report.channelId = channel.id;
  await saveReport(dir, report);
  return channel;
}
async function existingMessage(channel, messageId, botId, id) {
  if (!messageId) return history(channel, botId, id);
  let message;
  try { message = await channel.messages.fetch({ message: messageId, force: true, cache: false }); }
  catch (error) {
    if (Number(error?.code) === 10008) throw problem('MESSAGE_UNAVAILABLE');
    throw error;
  }
  if (!owned(message, botId, id)) throw problem('MESSAGE_CONFLICT');
  return message;
}
async function finishClose(dir, client, report) {
  const { state, guild } = await bound(dir, client);
  await permissions(guild);
  const all = await freshChannels(guild, state.channelId);
  privateChannel(all.get(state.categoryId), guild, client.user.id);
  const channel = all.get(report.channelId);
  if (!channel) throw problem('SAVED_CHANNEL_UNAVAILABLE');
  let closed = false;
  try { validateTicketChannel(channel, report, state, guild, client.user.id, true); closed = true; }
  catch { validateTicketChannel(channel, report, state, guild, client.user.id, false); }
  if (!closed) {
    await channel.permissionOverwrites.edit(report.openerId, {
      ViewChannel: true, ReadMessageHistory: true, SendMessages: false, AttachFiles: false,
      CreatePublicThreads: false, CreatePrivateThreads: false, SendMessagesInThreads: false,
    }, { type: OverwriteType.Member, reason: 'Bug report closed by its opener or a server administrator' });
    const refreshed = await guild.channels.fetch(channel.id, { force: true });
    validateTicketChannel(refreshed, report, state, guild, client.user.id, true);
  }
  const message = await existingMessage(channel, report.messageId, client.user.id, report.nonce);
  const payload = buildBugReportTicket({ report, openerId: report.openerId, closed: true });
  // Retain every existing attachment when replacing the components. No CDN
  // download or new upload is needed after a report has been successfully sent.
  const attachments = message.attachments && [...message.attachments.values()];
  if (attachments?.length && attachments.every(file => snowflake(file.id))) {
    payload.attachments = attachments.map(file => ({ id: file.id, filename: file.name }));
  }
  await message.edit(payload);
  report.status = 'closed';
  await saveReport(dir, report);
  await updateState(dir, client, current => {
    if (current.active[report.openerId] === report.nonce) delete current.active[report.openerId];
  });
  return report;
}
async function resumeReport(dir, client, id, options) {
  return lock(dir + ':report:' + id, async () => {
    const { state, guild } = await bound(dir, client);
    const report = await reportRecord(dir, id, state);
    if (['closed', 'rejected'].includes(report.status)) {
      await updateState(dir, client, current => {
        if (current.active[report.openerId] === id) delete current.active[report.openerId];
      });
      return report;
    }
    if (state.active[report.openerId] !== id) throw problem('STATE_INVALID');
    if (report.status === 'open') return report;
    await permissions(guild);
    if (report.status === 'closing') return finishClose(dir, client, report);
    // Validate/download all files before creating the private channel.
    let uploads;
    try { uploads = await prepareFiles(dir, report, options); }
    catch (error) {
      if (!report.channelAttempted && !report.channelId &&
          ['ATTACHMENT_INVALID', 'ATTACHMENT_TOO_LARGE', 'ATTACHMENT_UNAVAILABLE'].includes(error?.code)) {
        // No Discord channel has been attempted, so rejecting unusable evidence
        // cannot orphan an uncertain ticket. Consume the form but release the
        // user's active slot so a fresh upload can be submitted.
        report.status = 'rejected';
        for (const file of report.files) delete file.url;
        await saveReport(dir, report);
        await updateState(dir, client, current => {
          if (current.active[report.openerId] === id) delete current.active[report.openerId];
        });
        await fs.rm(filesPath(dir, id), { recursive: true, force: true }).catch(() => {});
      }
      throw error;
    }
    const channel = await ensureTicket(dir, client, report);
    let message = await existingMessage(channel, report.messageId, client.user.id, id);
    if (!message) {
      if (report.messageAttempted) throw problem('MESSAGE_CREATE_UNCERTAIN');
      report.messageAttempted = true;
      await saveReport(dir, report);
      try {
        message = await channel.send({
          ...buildBugReportTicket({ report, openerId: report.openerId }),
          files: uploads, nonce: report.nonce, enforceNonce: true,
        });
      } catch (error) {
        if (definitelyRejected(error)) {
          report.messageAttempted = false;
          await saveReport(dir, report);
        }
        throw error;
      }
      if (!owned(message, client.user.id, id)) throw problem('MESSAGE_CONFLICT');
    }
    report.messageId = message.id;
    await saveReport(dir, report);
    report.status = 'open';
    for (const file of report.files) delete file.url;
    await saveReport(dir, report);
    await fs.rm(filesPath(dir, id), { recursive: true, force: true }).catch(() => {});
    return report;
  });
}
async function provisionPanel(dir, client, options) {
  return lock(dir + ':panel', async () => {
    let { state, layout, guild } = await bound(dir, client);
    const me = await permissions(guild);
    const channel = await guild.channels.fetch(layout.channelIds['bug-reports'], { force: true });
    if (!channel || channel.guildId !== guild.id || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) throw problem('SAVED_CHANNEL_UNAVAILABLE');
    if (channel.viewable === false || !channel.permissionsFor(guild.roles.everyone)?.has(P.ViewChannel) ||
        (BigInt(channel.flags?.bitfield || 0) & (1n << 17n))) throw problem('PRIVATE_CHANNEL_CONFLICT');
    if (![P.ViewChannel, P.ReadMessageHistory, P.SendMessages].every(bit => channel.permissionsFor(me)?.has(bit))) throw problem('MISSING_PERMISSIONS');
    if (!state) {
      await lock(dir + ':state', async () => {
        const current = await bound(dir, client);
        state = current.state || {
          schema: 1, version: BUG_REPORT_VERSION, guildId: guild.id, channelId: channel.id,
          categoryId: null, categoryAttempted: false,
          panel: { messageId: null, nonce: randomNonce(), sendAttempted: false, renderHash: null, version: null },
          forms: {}, active: {},
        };
        await saveJson(path.join(dir, 'bug-reports.json'), state);
      });
    }
    const payload = buildBugReportPanel({ channels: layout.channelIds });
    const renderHash = hash(JSON.stringify(payload));
    let message = await existingMessage(channel, state.panel.messageId, client.user.id);
    let created = false;
    let updated = false;
    if (!message) {
      if (state.panel.sendAttempted) throw problem('MESSAGE_CREATE_UNCERTAIN');
      await updateState(dir, client, current => { current.panel.sendAttempted = true; });
      try { message = await channel.send({ ...payload, nonce: state.panel.nonce, enforceNonce: true }); }
      catch (error) {
        if (definitelyRejected(error)) await updateState(dir, client, current => { current.panel.sendAttempted = false; });
        throw error;
      }
      if (!owned(message, client.user.id)) throw problem('MESSAGE_CONFLICT');
      created = true;
      await updateState(dir, client, current => { current.panel.messageId = message.id; });
    } else {
      if (!state.panel.messageId) await updateState(dir, client, current => { current.panel.messageId = message.id; });
      if (state.panel.renderHash !== renderHash || state.panel.version !== BUG_REPORT_VERSION) {
        const edited = await message.edit(payload);
        if (!owned(edited, client.user.id) || edited.id !== message.id) throw problem('MESSAGE_CONFLICT');
        updated = true;
      }
    }
    await updateState(dir, client, current => {
      current.panel.renderHash = renderHash; current.panel.version = BUG_REPORT_VERSION;
      for (const [userId, form] of Object.entries(current.forms)) if (form.expiresAt <= now(options)) delete current.forms[userId];
    });
    return { guildId: guild.id, channelId: channel.id, messageId: message.id, created, updated };
  });
}
async function provisionBugReports(client, options = {}) {
  const result = { status: 'pending', version: BUG_REPORT_VERSION, guildId: null, channelId: null, messageId: null, created: false, updated: false };
  let dir;
  try {
    dir = dataDirectory(options);
    Object.assign(result, await provisionPanel(dir, client, options));
    const { state } = await bound(dir, client);
    for (const id of Object.values(state.active)) {
      try { await resumeReport(dir, client, id, options); }
      catch (error) { result.code = safeCode(error); }
    }
    if (!result.code) result.status = 'complete';
  } catch (error) { result.code = safeCode(error); }
  finally {
    if (dir) await saveJson(path.join(dir, 'bug-reports-status.json'), { ...result, updatedAt: new Date().toISOString() }).catch(() => {});
  }
  return result;
}
function replyPayload(text, channelId) { return buildBugReportStatus({ message: text, channelId }); }
async function answer(interaction, text, channelId) {
  const payload = replyPayload(text, channelId);
  if (interaction.deferred) {
    payload.flags = MessageFlags.IsComponentsV2;
    await interaction.editReply(payload);
  } else await interaction.reply(payload);
}
async function currentReport(dir, client, userId) {
  const { state } = await bound(dir, client);
  const id = state?.active[userId];
  return id ? reportRecord(dir, id, state) : null;
}
async function showCurrent(interaction, report) {
  if (!report) return answer(interaction, 'You do not have an active bug report. Choose Report a Bug to open the form.');
  if (report.channelId) return answer(interaction, report.status === 'closing' ? 'Your report is being closed.' : 'Your private bug report is here:', report.channelId);
  return answer(interaction, 'Your report has been received and is still being prepared. Please use My Report to check again.');
}
async function openForm(dir, interaction, options) {
  let active;
  let form;
  await updateState(dir, interaction.client, async state => {
    if (state.panel.messageId !== interaction.message.id || state.guildId !== interaction.guildId || state.channelId !== interaction.channelId) throw problem('FORM_INVALID');
    active = state.active[interaction.user.id];
    if (active) return;
    for (const [userId, value] of Object.entries(state.forms)) if (value.expiresAt <= now(options)) delete state.forms[userId];
    if (Object.keys(state.forms).length >= 500) throw problem('REPORT_LIMIT');
    form = { nonce: randomNonce(), expiresAt: now(options) + FORM_TTL, sourceMessageId: state.panel.messageId };
    state.forms[interaction.user.id] = form;
  });
  if (active) return showCurrent(interaction, await currentReport(dir, interaction.client, interaction.user.id));
  // Opening a modal is the initial acknowledgement. No REST reads, downloads or
  // ticket creation happen before it; only the tiny durable nonce binding above.
  await interaction.showModal(buildBugReportModal({ nonce: form.nonce }));
}
async function submitForm(dir, interaction, id, options) {
  const values = {};
  for (const [key, limit] of Object.entries(LIMITS)) {
    const value = interaction.fields.getTextInputValue(FIELDS[key]);
    if (typeof value !== 'string' || (key !== 'expected' && !value.trim()) || value.length > limit) throw problem('FORM_INVALID');
    values[key] = value.trim();
  }
  const files = submittedFiles(interaction);
  let active;
  await updateState(dir, interaction.client, async state => {
    const form = state.forms[interaction.user.id];
    if (!form || form.nonce !== id || form.sourceMessageId !== interaction.message.id ||
        state.panel.messageId !== interaction.message.id || state.guildId !== interaction.guildId || state.channelId !== interaction.channelId) throw problem('FORM_INVALID');
    if (form.expiresAt <= now(options)) throw problem('FORM_EXPIRED');
    active = state.active[interaction.user.id];
    if (active) { delete state.forms[interaction.user.id]; return; }
    if (Object.keys(state.active).length >= 500) throw problem('REPORT_LIMIT');
    const prior = await readJson(recordPath(dir, id), 32768);
    if (prior) {
      const report = validateReport(prior, id);
      if (report.openerId !== interaction.user.id || report.guildId !== state.guildId || report.sourceChannelId !== state.channelId) throw problem('GUILD_BINDING_CONFLICT');
    } else await saveReport(dir, {
      schema: 1, version: BUG_REPORT_VERSION, guildId: state.guildId, sourceChannelId: state.channelId,
      openerId: interaction.user.id, nonce: id, ...values, createdAt: new Date(now(options)).toISOString(), files,
      status: 'preparing', channelId: null, channelAttempted: false, messageId: null,
      messageAttempted: false, closeRequestedBy: null,
    });
    // Record first, then consume the one-time form and reserve the active slot.
    // No Discord mutation occurs until both durable writes have completed.
    state.active[interaction.user.id] = id;
    delete state.forms[interaction.user.id];
    active = id;
  });
  const report = await resumeReport(dir, interaction.client, active, options);
  await showCurrent(interaction, report);
}
async function closeReport(dir, interaction, id) {
  await lock(dir + ':report:' + id, async () => {
    const { state, guild } = await bound(dir, interaction.client);
    const report = await reportRecord(dir, id, state);
    if (report.guildId !== interaction.guildId || report.channelId !== interaction.channelId ||
        report.messageId !== interaction.message.id || !owned(interaction.message, interaction.client.user.id, id)) throw problem('FORM_INVALID');
    if (interaction.user.id !== report.openerId && !interaction.memberPermissions?.has(P.Administrator) &&
        interaction.user.id !== guild.ownerId) throw problem('FORM_INVALID');
    if (report.status === 'closed') return answer(interaction, 'This report is already closed.');
    if (state.active[report.openerId] !== id || !['open', 'closing'].includes(report.status)) throw problem('FORM_INVALID');
    report.status = 'closing';
    report.closeRequestedBy = interaction.user.id;
    await saveReport(dir, report);
    await finishClose(dir, interaction.client, report);
    await answer(interaction, 'Report closed. The private channel has been kept as a read-only archive.', report.channelId);
  });
}
async function handleBugReportInteraction(interaction, options = {}) {
  const id = interaction?.customId;
  const modal = interaction?.isModalSubmit?.() && typeof id === 'string' && id.startsWith(IDS.submitPrefix) && nonce(id.slice(IDS.submitPrefix.length));
  const close = interaction?.isButton?.() && typeof id === 'string' && id.startsWith(IDS.closePrefix) && nonce(id.slice(IDS.closePrefix.length));
  const panel = interaction?.isButton?.() && PANEL_IDS.has(id);
  if ((!modal && !close && !panel) || !snowflake(interaction.guildId) || !snowflake(interaction.channelId) ||
      !snowflake(interaction.user?.id) || interaction.deferred || interaction.replied ||
      !owned(interaction.message, interaction.client?.user?.id, close ? id.slice(IDS.closePrefix.length) : undefined)) return false;
  let dir;
  try {
    dir = dataDirectory(options);
    // Submissions and closure acknowledge privately before all disk/network I/O.
    if (modal || close) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { state } = await bound(dir, interaction.client);
    if (!state || state.guildId !== interaction.guildId ||
        (!close && (state.channelId !== interaction.channelId || state.panel.messageId !== interaction.message.id))) {
      if (interaction.deferred) await answer(interaction, 'This form is no longer available. Open a new form from the Bug Reports panel.');
      return false;
    }
    if (modal) await submitForm(dir, interaction, id.slice(IDS.submitPrefix.length), options);
    else if (close) await closeReport(dir, interaction, id.slice(IDS.closePrefix.length));
    else if (id === IDS.report) await openForm(dir, interaction, options);
    else if (id === IDS.mine) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await showCurrent(interaction, await currentReport(dir, interaction.client, interaction.user.id));
    } else if (id === IDS.tips) await interaction.reply(buildReportingTips());
    else if (id === IDS.visitGame) await interaction.reply({ content: 'Game will be available soon.', flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  } catch (error) {
    const code = safeCode(error);
    const message = ['FORM_INVALID', 'FORM_EXPIRED'].includes(code) ?
      'This form is invalid, already used, or expired. Please open a new form from the Bug Reports panel.' :
      ['ATTACHMENT_INVALID', 'ATTACHMENT_TOO_LARGE', 'ATTACHMENT_UNAVAILABLE'].includes(code) ?
        'Use up to 3 Discord uploads with a combined size of at most 8 MiB. Please open a new form and try again.' :
        'Your request could not be completed yet. Please check My Report before submitting another report.';
    await answer(interaction, message).catch(() => {});
  }
  return true;
}

module.exports = { provisionBugReports, handleBugReportInteraction };

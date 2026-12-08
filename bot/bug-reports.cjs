'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { readEmojiIds } = require('./community-theme.cjs');
const { assertCurrentAdministrator } = require('./admin-authority.cjs');
const { validateLayoutState } = require('./layout-state.cjs');
const { getConfiguredGame } = require('./game-stats.cjs');
const { buildGameLink } = require('./game-stats-content.cjs');
const { ChannelType, PermissionFlagsBits: P, OverwriteType, MessageFlags, FileBuilder } = require('discord.js');
const {
  BUG_REPORT_VERSION, TICKET_UI_VERSION, BUG_REPORT_IDS: IDS, BUG_REPORT_FIELD_IDS: FIELDS,
  buildBugReportPanel, buildBugReportModal, buildBugReportActionModal,
  buildBugReportTicket, buildReportingTips, buildBugReportStatus,
} = require('./bug-report-content.cjs');
const { buildBugReportExport } = require('./bug-report-export.cjs');

const MAX_BYTES = 8 * 1024 * 1024;
const FORM_TTL = 15 * 60 * 1000;
const MAX_RECORD_BYTES = 4 * 1024 * 1024;
const TRANSITION_RESERVE_BYTES = 1024;
const MAX_INDEX_BYTES = 1024 * 1024;
const MAX_RECENT_REPORTS = 10000;
const MAX_HISTORY = 500;
const MAX_NOTE = 1000;
const MIGRATION_BATCH = 5;
const HISTORY_KINDS = new Set(['opened', 'claimed', 'released', 'request_info', 'add_details', 'closed', 'reopened']);
const WORKFLOW_STAGES = new Set(['open', 'in_review', 'waiting_on_member']);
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
  'ACTION_FORBIDDEN', 'CLAIM_CONFLICT', 'HISTORY_LIMIT', 'REPORT_BUSY', 'REPORT_RECORD_CAPACITY', 'ADMIN_REQUIRED', 'ADMIN_STATE_UNCERTAIN',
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
function actionPath(dir, userId) {
  if (!snowflake(userId)) throw problem('STATE_INVALID');
  return path.join(dir, 'bug-reports', 'actions', userId + '.json');
}
function date(value) { return typeof value === 'string' && Number.isFinite(Date.parse(value)); }
function staff(interaction, guild) {
  return interaction.user.id === guild.ownerId || !!interaction.memberPermissions?.has(P.Administrator);
}
function canUseTicket(interaction, report, guild) {
  return interaction.user.id === report.openerId || staff(interaction, guild);
}
async function authorizeTicket(dir, interaction, report, guild, administratorOnly = false) {
  let authority;
  if (administratorOnly || interaction.user.id !== report.openerId) {
    authority = await assertCurrentAdministrator(guild, interaction.user.id);
    const channel = await ticketChannel(dir, interaction.client, report, report.status === 'closed');
    await existingMessage(channel, report.messageId, interaction.client.user.id, report.nonce);
  }
  // Both member and staff actions must use privacy evidence newer than the
  // final summary read, including the read following a staff-authority check.
  const surface = await ticketSurface(dir, interaction.client, report, report.status === 'closed');
  const assertAccess = () => { authority?.assertCurrent(); surface.assertCurrent(); };
  assertAccess();
  return assertAccess;
}
function freshWorkflow() {
  return { schema: 1, stage: 'open', assigneeId: null, lastNote: null, history: [],
    revision: 0, renderedRevision: null, uiVersion: null, lastActionId: null };
}
function workflow(report) {
  if (report.workflow === undefined) report.workflow = freshWorkflow();
  return report.workflow;
}
function validHistoryEntry(entry) {
  return object(entry) && nonce(entry.id) && HISTORY_KINDS.has(entry.kind) &&
    snowflake(entry.actorId) && date(entry.at) && typeof entry.text === 'string' && entry.text.length <= MAX_NOTE;
}
function validateWorkflow(value) {
  if (!object(value) || value.schema !== 1 || !WORKFLOW_STAGES.has(value.stage) ||
      (value.assigneeId !== null && !snowflake(value.assigneeId)) ||
      !Array.isArray(value.history) || value.history.length > MAX_HISTORY ||
      !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      (value.lastActionId !== undefined && value.lastActionId !== null && !snowflake(value.lastActionId)) ||
      (value.renderedRevision !== null && (!Number.isSafeInteger(value.renderedRevision) || value.renderedRevision < 0 || value.renderedRevision > value.revision)) ||
      (value.uiVersion !== null && (typeof value.uiVersion !== 'string' || value.uiVersion.length > 80))) throw problem('STATE_INVALID');
  const ids = new Set();
  for (const entry of value.history) {
    if (!validHistoryEntry(entry) || ids.has(entry.id)) throw problem('STATE_INVALID');
    ids.add(entry.id);
  }
  if (value.lastNote !== null && (!validHistoryEntry(value.lastNote) ||
      !['request_info', 'add_details'].includes(value.lastNote.kind) ||
      !value.history.some(entry => JSON.stringify(entry) === JSON.stringify(value.lastNote)))) throw problem('STATE_INVALID');
  return value;
}
function appendHistory(report, kind, actorId, options, text = '', eventId = randomNonce()) {
  const value = workflow(report);
  if (value.history.some(entry => entry.id === eventId)) return false;
  // Keep the entire recorded history. Reserve the final entry for closure.
  if (value.history.length >= (kind === 'closed' ? MAX_HISTORY : MAX_HISTORY - 1)) throw problem('HISTORY_LIMIT');
  const entry = { id: eventId, kind, actorId, at: new Date(now(options)).toISOString(), text };
  if (!validHistoryEntry(entry)) throw problem('STATE_INVALID');
  value.history.push(entry);
  value.revision++;
  if (kind === 'request_info' || kind === 'add_details') value.lastNote = entry;
  return true;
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
function validateLayout(value) {
  if (!value) throw problem('LAYOUT_PENDING');
  validateLayoutState(value);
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
      Object.keys(state.forms).length > 500 || Object.keys(state.active).length > 500 ||
      (state.reportScanAfter !== undefined && state.reportScanAfter !== null && !nonce(state.reportScanAfter))) throw problem('STATE_INVALID');
  const activeNonces = new Set();
  for (const [userId, id] of Object.entries(state.active)) {
    if (!snowflake(userId) || !nonce(id) || activeNonces.has(id)) throw problem('STATE_INVALID');
    activeNonces.add(id);
  }
  for (const [userId, form] of Object.entries(state.forms)) {
    if (!snowflake(userId) || !object(form) || !nonce(form.nonce) ||
        !Number.isSafeInteger(form.expiresAt) || !snowflake(form.sourceMessageId)) throw problem('STATE_INVALID');
  }
  if (state.latest !== undefined) {
    if (!object(state.latest) || Object.keys(state.latest).length > MAX_RECENT_REPORTS) throw problem('STATE_INVALID');
    const recentNonces = new Set();
    for (const [userId, item] of Object.entries(state.latest)) {
      if (!snowflake(userId) || !object(item) || Object.keys(item).length !== 2 || !nonce(item.nonce) ||
          !snowflake(item.order) || recentNonces.has(item.nonce)) throw problem('STATE_INVALID');
      recentNonces.add(item.nonce);
    }
  }
  if (state.pendingReopens !== undefined) {
    if (!object(state.pendingReopens) || Object.keys(state.pendingReopens).length > 500) throw problem('STATE_INVALID');
    for (const [userId, intent] of Object.entries(state.pendingReopens)) {
      if (!snowflake(userId) || !object(intent) || !nonce(intent.reportNonce) || !nonce(intent.eventId) ||
          !snowflake(intent.actorId) || (intent.interactionId !== undefined && !snowflake(intent.interactionId)) ||
          state.active[userId] !== intent.reportNonce) throw problem('STATE_INVALID');
    }
  }
  return state;
}
function trimRecentReports(state) {
  if (!state.latest) return;
  const entries = Object.entries(state.latest);
  let bytes = Buffer.byteLength(JSON.stringify(state, null, 2) + '\n');
  let count = entries.length;
  if (count <= MAX_RECENT_REPORTS && bytes <= MAX_INDEX_BYTES) return;
  // Discovery metadata is optional. Keep active users' pointers where possible;
  // active itself still finds their current report if space is exceptionally low.
  entries.sort(([a, x], [b, y]) => Number(!!state.active[a]) - Number(!!state.active[b])
    || (BigInt(x.order) < BigInt(y.order) ? -1 : BigInt(x.order) > BigInt(y.order) ? 1 : a < b ? -1 : a > b ? 1 : 0));
  for (const [userId, value] of entries) {
    if (count <= MAX_RECENT_REPORTS && bytes <= MAX_INDEX_BYTES) break;
    delete state.latest[userId];
    count--;
    // This compact tuple is smaller than the removed pretty-printed entry, so
    // the running estimate stays conservative without quadratic serialization.
    bytes -= Buffer.byteLength(JSON.stringify([userId, value]));
  }
}
function rememberRecentReport(state, report) {
  if (!['open', 'closed', 'closing', 'reopening'].includes(report.status) ||
      !snowflake(report.channelId) || !snowflake(report.messageId) ||
      (state.active[report.openerId] && state.active[report.openerId] !== report.nonce)) return;
  let order = report.channelId;
  const action = report.workflow?.lastActionId;
  if (snowflake(action) && BigInt(action) > BigInt(order)) order = action;
  const previous = state.latest?.[report.openerId];
  if (previous && BigInt(previous.order) > BigInt(order)) return;
  if (previous && previous.order === order && previous.nonce !== report.nonce) throw problem('STATE_INVALID');
  state.latest ||= {};
  state.latest[report.openerId] = { nonce: report.nonce, order };
}
async function bound(dir, client) {
  const [raw, layoutRaw] = await Promise.all([
    readJson(path.join(dir, 'bug-reports.json'), MAX_INDEX_BYTES), readJson(path.join(dir, 'server-layout.json'), 32768),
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
    trimRecentReports(context.state);
    validateState(context.state);
    if (Buffer.byteLength(JSON.stringify(context.state, null, 2) + '\n') > MAX_INDEX_BYTES) throw problem('STATE_INVALID');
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
    if (reportNonce) {
      // Old summaries remain valid during the in-place UI migration.
      if (ids.length === 1 && ids[0] === IDS.closePrefix + reportNonce) return true;
      const required = [IDS.closePrefix, IDS.infoPrefix, IDS.detailsPrefix,
        IDS.downloadPrefix, IDS.reopenPrefix].map(prefix => prefix + reportNonce);
      const actual = new Set(ids);
      return ids.length === 6 && actual.size === 6 && required.every(id => actual.has(id)) &&
        (actual.has(IDS.claimPrefix + reportNonce) !== actual.has(IDS.releasePrefix + reportNonce));
    }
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
async function freshChannels(guild, sourceId, requireSource = true) {
  const fetched = await guild.channels.fetch();
  if (!fetched || typeof fetched.values !== 'function') throw problem('CHANNEL_STATE_UNCERTAIN');
  const all = new Map();
  for (const channel of fetched.values()) {
    if (!channel || !snowflake(channel.id) || channel.guildId !== guild.id || all.has(channel.id)) throw problem('CHANNEL_STATE_UNCERTAIN');
    all.set(channel.id, channel);
  }
  if (requireSource && !all.has(sourceId)) throw problem('CHANNEL_STATE_UNCERTAIN');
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
function privateChannel(channel, guild, botId, openerId, closed = false, readOnly = false) {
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
  const required = readOnly ? [P.ViewChannel, P.ReadMessageHistory]
    : [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.ManageChannels, P.ManageRoles];
  if (!me || !required.every(bit => channel.permissionsFor(me)?.has(bit))) throw problem('MISSING_PERMISSIONS');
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
      !['preparing', 'opening', 'open', 'closing', 'closed', 'rejected', 'reopening'].includes(report.status) ||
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
      (['open', 'closing', 'closed', 'reopening'].includes(report.status) && (!report.messageId || !report.channelId)) ||
      (report.reopenRequestedBy !== undefined && report.reopenRequestedBy !== null && !snowflake(report.reopenRequestedBy)) ||
      (report.transitionId !== undefined && report.transitionId !== null && !nonce(report.transitionId))) throw problem('STATE_INVALID');
  if (report.workflow !== undefined) validateWorkflow(report.workflow);
  return report;
}
async function reportRecord(dir, id, state) {
  const report = validateReport(await readJson(recordPath(dir, id), MAX_RECORD_BYTES), id);
  if (report.guildId !== state.guildId || report.sourceChannelId !== state.channelId) throw problem('GUILD_BINDING_CONFLICT');
  return report;
}
function assertReportBudget(report, reserve = 0) {
  let bytes;
  try { bytes = Buffer.byteLength(JSON.stringify(report, null, 2) + '\n'); }
  catch { throw problem('STATE_INVALID'); }
  if (bytes > MAX_RECORD_BYTES - reserve) throw problem('REPORT_RECORD_CAPACITY');
}
function assertOpenUpdateBudget(report, options) {
  // A new note or assignment must not spend the room needed to close later.
  // Existing durable notes/assignments still recover without this new gate.
  const value = workflow(report);
  let next = 0;
  while (value.history.some(entry => entry.id === next.toString(16).padStart(24, '0'))) next++;
  assertTransitionBudget({ ...report, status: 'closing', closeRequestedBy: '9'.repeat(22),
    transitionId: next.toString(16).padStart(24, '0'), workflow: { ...value, lastActionId: '9'.repeat(22) } }, 'closed', options);
}
function assertTransitionBudget(report, kind, options, intent) {
  // Project on a copy so a failed preflight preserves existing records and
  // already durable intents. Include the largest intermediate rendered state.
  let projected;
  try { projected = JSON.parse(JSON.stringify(report)); }
  catch { throw problem('STATE_INVALID'); }
  const value = workflow(projected);
  if (kind === 'closed') {
    projected.status = 'closing';
    projected.transitionId ||= randomNonce();
    appendHistory(projected, 'closed', projected.closeRequestedBy || projected.openerId, options, '', projected.transitionId);
  } else if (kind === 'reopened') {
    if (!intent || intent.reportNonce !== projected.nonce) throw problem('STATE_INVALID');
    projected.status = 'reopening';
    projected.reopenRequestedBy = intent.actorId;
    projected.transitionId = intent.eventId;
    if (intent.interactionId && (!value.lastActionId || BigInt(intent.interactionId) > BigInt(value.lastActionId))) {
      value.lastActionId = intent.interactionId;
    }
    value.stage = value.assigneeId ? 'in_review' : 'open';
    appendHistory(projected, 'reopened', intent.actorId, options, '', intent.eventId);
  } else throw problem('STATE_INVALID');
  value.renderedRevision = value.revision;
  value.uiVersion = TICKET_UI_VERSION;
  validateReport(projected, projected.nonce);
  assertReportBudget(projected, TRANSITION_RESERVE_BYTES);
  if (kind === 'reopened') {
    // Reopening must leave enough space to close again, including an actor
    // with a longer snowflake and a distinct final event. No event is saved.
    let next = 0;
    while (value.history.some(entry => entry.id === next.toString(16).padStart(24, '0'))) next++;
    projected.status = 'closing';
    projected.reopenRequestedBy = null;
    projected.closeRequestedBy = '9'.repeat(22);
    projected.transitionId = next.toString(16).padStart(24, '0');
    value.lastActionId = '9'.repeat(22);
    appendHistory(projected, 'closed', projected.closeRequestedBy, options, '', projected.transitionId);
    value.renderedRevision = value.revision;
    validateReport(projected, projected.nonce);
    assertReportBudget(projected, TRANSITION_RESERVE_BYTES);
  }
}
async function saveReport(dir, report) {
  assertReportBudget(report);
  await saveJson(recordPath(dir, report.nonce), report);
}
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
function validateTicketChannel(channel, report, state, guild, botId, closed = false, readOnly = false) {
  if (!channel || (report.channelId && channel.id !== report.channelId) ||
      channel.parentId !== state.categoryId || channel.topic !== topic(report)) throw problem('PRIVATE_CHANNEL_CONFLICT');
  return privateChannel(channel, guild, botId, report.openerId, closed, readOnly);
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
    if (Number(error?.code) === 10008 && (error.status === undefined || error.status === 404)) throw problem('MESSAGE_UNAVAILABLE');
    throw error;
  }
  if (!message) throw problem('HISTORY_UNCERTAIN');
  if (message.id !== messageId || !owned(message, botId, id)) throw problem('MESSAGE_CONFLICT');
  return message;
}
async function ticketSurface(dir, client, report, closed) {
  const { state, guild } = await bound(dir, client);
  const cache = guild.channels.cache;
  await permissions(guild);
  const category = await guild.channels.fetch(state.categoryId, { force: true });
  if (!category || category.id !== state.categoryId) throw problem('PRIVATE_CHANNEL_CONFLICT');
  privateChannel(category, guild, client.user.id);
  const channel = await guild.channels.fetch(report.channelId, { force: true });
  const assertCurrent = () => {
    if (category?.id !== state.categoryId) throw problem('PRIVATE_CHANNEL_CONFLICT');
    privateChannel(category, guild, client.user.id);
    validateTicketChannel(channel, report, state, guild, client.user.id, closed);
    if (cache && guild.channels.cache !== cache) throw problem('PRIVATE_CHANNEL_CONFLICT');
    // Forced SDK reads populate this cache. A ChannelDelete during the later
    // channel lookup invalidates the earlier category response as well.
    if (cache && (!cache.has(state.categoryId) || !cache.has(report.channelId))) throw problem('SAVED_CHANNEL_UNAVAILABLE');
    const currentCategory = cache?.get?.(state.categoryId); const currentChannel = cache?.get?.(report.channelId);
    if (currentCategory) {
      if (currentCategory.id !== state.categoryId) throw problem('PRIVATE_CHANNEL_CONFLICT');
      privateChannel(currentCategory, guild, client.user.id);
    }
    if (currentChannel) validateTicketChannel(currentChannel, report, state, guild, client.user.id, closed);
  };
  // Both exact REST bindings must still be private after the last channel
  // read. Later known SDK changes only invalidate this captured evidence.
  assertCurrent();
  return { channel, assertCurrent };
}
async function ticketChannel(dir, client, report, closed) {
  return (await ticketSurface(dir, client, report, closed)).channel;
}
function renderPending(report) {
  return !report.workflow || report.workflow.uiVersion !== TICKET_UI_VERSION ||
    report.workflow.renderedRevision !== report.workflow.revision;
}
async function renderSummary(dir, client, report, channel, closed) {
  const value = workflow(report);
  assertReportBudget({ ...report, workflow: { ...value, renderedRevision: value.revision, uiVersion: TICKET_UI_VERSION } });
  const message = await existingMessage(channel, report.messageId, client.user.id, report.nonce);
  // The saved transition remains pending until this edit succeeds, while the
  // visible summary already describes the final usable state.
  const display = { ...report, status: closed ? 'closed' : 'open' };
  const payload = buildBugReportTicket({ report: display, openerId: report.openerId, closed });
  // Reuse existing attachment IDs. Updating a summary must never download or
  // replace files and must not drop files that Discord already accepted.
  const attachments = message.attachments && [...message.attachments.values()];
  if (attachments?.length && attachments.every(file => snowflake(file.id))) {
    payload.attachments = attachments.map(file => ({ id: file.id, filename: file.name }));
  }
  // Fetching the saved summary can outlive a channel permission change. Never
  // render a newly saved private note through the earlier channel snapshot.
  await ticketChannel(dir, client, report, closed);
  const edited = await message.edit(payload);
  if (!owned(edited, client.user.id, report.nonce) || edited.id !== report.messageId) throw problem('MESSAGE_CONFLICT');
  value.renderedRevision = value.revision;
  value.uiVersion = TICKET_UI_VERSION;
  await saveReport(dir, report);
}
async function refreshSummary(dir, client, report) {
  if (!renderPending(report)) return;
  const closed = report.status === 'closed';
  if (!closed && report.status !== 'open') throw problem('REPORT_BUSY');
  workflow(report);
  const channel = await ticketChannel(dir, client, report, closed);
  await renderSummary(dir, client, report, channel, closed);
}
async function finishClose(dir, client, report, options) {
  assertTransitionBudget(report, 'closed', options);
  const { state, guild } = await bound(dir, client);
  await permissions(guild);
  const all = await freshChannels(guild, state.channelId, false);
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
  if (!report.transitionId) report.transitionId = randomNonce();
  appendHistory(report, 'closed', report.closeRequestedBy || report.openerId, options, '', report.transitionId);
  await saveReport(dir, report);
  await renderSummary(dir, client, report, channel, true);
  report.status = 'closed';
  report.transitionId = null;
  await saveReport(dir, report);
  await updateState(dir, client, current => {
    rememberRecentReport(current, report);
    if (current.pendingReopens?.[report.openerId]?.reportNonce === report.nonce) delete current.pendingReopens[report.openerId];
    if (current.active[report.openerId] === report.nonce) delete current.active[report.openerId];
  });
  return report;
}
async function finishReopen(dir, client, report, options) {
  const { state, guild } = await bound(dir, client);
  const intent = state.pendingReopens?.[report.openerId];
  if (!intent || intent.reportNonce !== report.nonce || state.active[report.openerId] !== report.nonce) throw problem('STATE_INVALID');
  assertTransitionBudget(report, 'reopened', options, intent);
  await permissions(guild);
  const all = await freshChannels(guild, state.channelId, false);
  privateChannel(all.get(state.categoryId), guild, client.user.id);
  const channel = all.get(report.channelId);
  if (!channel) throw problem('SAVED_CHANNEL_UNAVAILABLE');
  let reopened = false;
  try { validateTicketChannel(channel, report, state, guild, client.user.id, false); reopened = true; }
  catch { validateTicketChannel(channel, report, state, guild, client.user.id, true); }
  if (!reopened) {
    await channel.permissionOverwrites.edit(report.openerId, {
      ViewChannel: true, ReadMessageHistory: true, SendMessages: true, AttachFiles: true,
      CreatePublicThreads: false, CreatePrivateThreads: false, SendMessagesInThreads: false,
    }, { type: OverwriteType.Member, reason: 'Bug report reopened by its opener or a server administrator' });
    const refreshed = await guild.channels.fetch(channel.id, { force: true });
    validateTicketChannel(refreshed, report, state, guild, client.user.id, false);
  }
  const value = workflow(report);
  value.stage = value.assigneeId ? 'in_review' : 'open';
  appendHistory(report, 'reopened', intent.actorId, options, '', intent.eventId);
  await saveReport(dir, report);
  await renderSummary(dir, client, report, channel, false);
  report.status = 'open';
  report.reopenRequestedBy = null;
  report.transitionId = null;
  await saveReport(dir, report);
  await updateState(dir, client, current => {
    rememberRecentReport(current, report);
    if (current.pendingReopens?.[report.openerId]?.eventId === intent.eventId) delete current.pendingReopens[report.openerId];
  });
  return report;
}
async function resumeReportLocked(dir, client, id, options) {
  const { state, guild } = await bound(dir, client);
  const report = await reportRecord(dir, id, state);
  const intent = state.pendingReopens?.[report.openerId];
  if (intent?.reportNonce === id) {
    if (['closed', 'reopening'].includes(report.status)) assertTransitionBudget(report, 'reopened', options, intent);
    if (intent.interactionId && (!workflow(report).lastActionId || BigInt(intent.interactionId) > BigInt(workflow(report).lastActionId))) {
      workflow(report).lastActionId = intent.interactionId;
      await saveReport(dir, report);
    }
    if (report.status === 'closed') {
      report.status = 'reopening'; report.reopenRequestedBy = intent.actorId; report.transitionId = intent.eventId;
      await saveReport(dir, report);
    } else if (report.status === 'open') {
      await updateState(dir, client, current => {
        if (current.pendingReopens?.[report.openerId]?.eventId === intent.eventId) delete current.pendingReopens[report.openerId];
      });
    } else if (report.status !== 'reopening') throw problem('STATE_INVALID');
  }
  if (['closed', 'rejected'].includes(report.status)) {
    await updateState(dir, client, current => {
      if (report.status === 'closed') rememberRecentReport(current, report);
      if (current.active[report.openerId] === id) delete current.active[report.openerId];
    });
    if (report.status === 'closed' && options.refreshUi !== false) await refreshSummary(dir, client, report);
    return report;
  }
  if (state.active[report.openerId] !== id) throw problem('STATE_INVALID');
  if (report.status === 'open') {
    if (options.refreshUi !== false) await refreshSummary(dir, client, report);
    return report;
  }
  await permissions(guild);
  if (report.status === 'closing') return finishClose(dir, client, report, options);
  if (report.status === 'reopening') return finishReopen(dir, client, report, options);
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
  let sent = false;
  if (!message) {
    if (report.messageAttempted) throw problem('MESSAGE_CREATE_UNCERTAIN');
    report.messageAttempted = true;
    await saveReport(dir, report);
    try { await ticketChannel(dir, client, report, false); }
    catch (error) {
      // No POST has started. Retire only this definitely unsent marker; if the
      // retirement cannot be saved, normal recovery remains conservative.
      report.messageAttempted = false;
      await saveReport(dir, report);
      throw error;
    }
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
    sent = true;
  }
  report.messageId = message.id;
  await saveReport(dir, report);
  report.status = 'open';
  const value = workflow(report);
  if (sent) { value.renderedRevision = value.revision; value.uiVersion = TICKET_UI_VERSION; }
  for (const file of report.files) delete file.url;
  await saveReport(dir, report);
  await fs.rm(filesPath(dir, id), { recursive: true, force: true }).catch(() => {});
  if (!sent) await renderSummary(dir, client, report, channel, false);
  await updateState(dir, client, current => { rememberRecentReport(current, report); });
  return report;
}
async function resumeReport(dir, client, id, options) {
  return lock(dir + ':report:' + id, () => resumeReportLocked(dir, client, id, options));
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
        if (!current.state) {
          let directory;
          try {
            directory = await fs.opendir(path.join(dir, 'bug-reports', 'reports'));
            if (await directory.read()) throw problem('STATE_INVALID');
          } catch (error) { if (error.code !== 'ENOENT') throw problem('STATE_INVALID'); }
          finally { if (directory) await directory.close(); }
        }
        state = current.state || {
          schema: 1, version: BUG_REPORT_VERSION, guildId: guild.id, channelId: channel.id,
          categoryId: null, categoryAttempted: false,
          panel: { messageId: null, nonce: randomNonce(), sendAttempted: false, renderHash: null, version: null },
          forms: {}, active: {},
        };
        await saveJson(path.join(dir, 'bug-reports.json'), state);
      });
    }
    const payload = buildBugReportPanel({ channels: layout.channelIds, emojiIds: await readEmojiIds(dir, guild) });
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
async function migrateTicketSummaries(dir, client, options) {
  let names;
  try { names = await fs.readdir(path.join(dir, 'bug-reports', 'reports'), { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return { updated: false }; throw error; }
  const ids = names.filter(entry => entry.isFile() && /^[a-f0-9]{24}\.json$/.test(entry.name))
    .map(entry => entry.name.slice(0, -5)).sort();
  const { state } = await bound(dir, client);
  const remaining = ids.filter(id => !state.reportScanAfter || id > state.reportScanAfter);
  let last = null;
  let edits = 0;
  let attempts = 0;
  let code;
  const recent = [];
  // Limit both local scanning and remote summary edits. Archived tickets from
  // earlier releases receive their reopen/export buttons without reposting.
  for (const id of remaining.slice(0, 100)) {
    last = id;
    try {
      const report = await reportRecord(dir, id, state);
      if (['open', 'closed'].includes(report.status)) recent.push({ status: report.status, nonce: report.nonce,
        channelId: report.channelId, messageId: report.messageId, openerId: report.openerId,
        workflow: { lastActionId: report.workflow?.lastActionId } });
      if (['open', 'closed'].includes(report.status) && renderPending(report)) {
        attempts++;
        await resumeReport(dir, client, id, options);
        edits++;
      }
    } catch (error) { code = safeCode(error); }
    if (attempts >= MIGRATION_BATCH) break;
  }
  await updateState(dir, client, current => {
    for (const report of recent) rememberRecentReport(current, report);
    current.reportScanAfter = last && last !== ids.at(-1) ? last : null;
  });
  return { updated: edits > 0, ...(code ? { code } : {}) };
}
async function cleanupActionForms(dir, options) {
  let entries;
  try { entries = await fs.readdir(path.join(dir, 'bug-reports', 'actions'), { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const entry of entries.slice(0, 100)) {
    if (!entry.isFile() || !/^[0-9]{16,22}\.json$/.test(entry.name)) continue;
    const userId = entry.name.slice(0, -5);
    await lock(dir + ':action:' + userId, async () => {
      const form = await readJson(actionPath(dir, userId), 4096);
      // Corrupt private state is not silently discarded.
      if (form) {
        validateActionForm(form);
        if (form.userId !== userId) throw problem('STATE_INVALID');
      }
      if (form && form.expiresAt <= now(options)) {
        await fs.unlink(actionPath(dir, userId)).catch(error => { if (error.code !== 'ENOENT') throw error; });
      }
    });
  }
}
async function provisionBugReports(client, options = {}) {
  const result = { status: 'pending', version: BUG_REPORT_VERSION, guildId: null, channelId: null, messageId: null, created: false, updated: false };
  let dir;
  try {
    dir = dataDirectory(options);
    try { Object.assign(result, await provisionPanel(dir, client, options)); }
    catch (error) { result.code = safeCode(error); }
    const { state } = await bound(dir, client);
    if (!state) throw problem('LAYOUT_PENDING');
    result.guildId = state.guildId;
    result.channelId = state.channelId;
    result.messageId = state.panel.messageId;
    // A public panel or source channel can be removed while a previously
    // authorized private transition is waiting for its final response.
    // Continue exact private recovery without replacing that public surface.
    for (const id of Object.values(state.active)) {
      try { await resumeReport(dir, client, id, { ...options, refreshUi: false }); }
      catch (error) { result.code ||= safeCode(error); }
    }
    const migration = await migrateTicketSummaries(dir, client, options);
    result.updated ||= migration.updated;
    if (migration.code) result.code ||= migration.code;
    await cleanupActionForms(dir, options);
    if (!result.code) result.status = 'complete';
  } catch (error) { result.code ||= safeCode(error); }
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
async function currentReport(dir, client, userId, includeRecent = false) {
  const { state } = await bound(dir, client);
  const id = state?.active[userId] || (includeRecent ? state?.latest?.[userId]?.nonce : null);
  const report = id ? await reportRecord(dir, id, state) : null;
  if (report && report.openerId !== userId) throw problem('STATE_INVALID');
  if (report && id !== state.active[userId] && !['open', 'closed', 'closing', 'reopening'].includes(report.status)) throw problem('STATE_INVALID');
  return report;
}
async function showCurrent(dir, interaction, report) {
  if (!report) return answer(interaction, 'You do not have an active bug report. Choose Report a Bug to open the form.');
  const result = await lock(dir + ':report:' + report.nonce, async () => {
    const { state, guild } = await bound(dir, interaction.client);
    report = await reportRecord(dir, report.nonce, state);
    if (report.openerId !== interaction.user.id) throw problem('STATE_INVALID');
    if (!report.channelId || !report.messageId) return { text: 'Your report has been received and is still being prepared. Please use My Report to check again.' };
    try {
      const [category, initial] = await Promise.all([
        guild.channels.fetch(state.categoryId, { force: true }), guild.channels.fetch(report.channelId, { force: true }),
      ]);
      if (!category || !initial) throw problem('SAVED_CHANNEL_UNAVAILABLE');
      if (category.id !== state.categoryId || initial.id !== report.channelId) throw problem('PRIVATE_CHANNEL_CONFLICT');
      privateChannel(category, guild, interaction.client.user.id, undefined, false, true);
      const validate = channel => {
        if (!channel) throw problem('SAVED_CHANNEL_UNAVAILABLE');
        if (channel.id !== report.channelId) throw problem('PRIVATE_CHANNEL_CONFLICT');
        try { return validateTicketChannel(channel, report, state, guild, interaction.client.user.id, report.status === 'closed', true); }
        catch (error) {
          if (!['closing', 'reopening'].includes(report.status) || error.code !== 'PRIVATE_CHANNEL_CONFLICT') throw error;
          return validateTicketChannel(channel, report, state, guild, interaction.client.user.id, true, true);
        }
      };
      validate(initial);
      const message = await existingMessage(initial, report.messageId, interaction.client.user.id, report.nonce);
      if (message?.id !== report.messageId) throw problem('MESSAGE_CONFLICT');
      validate(await guild.channels.fetch(report.channelId, { force: true }));
      const full = (report.workflow?.history.length || 0) >= MAX_HISTORY - 1;
      const status = report.status === 'closed' ? full
        ? 'Your most recent bug report is closed. Its record remains available here. This archive has reached its activity limit; open a new report for further updates.'
        : 'Your most recent bug report is closed. Open its archived channel to download the record or use Reopen Report if you have no other report open.'
        : report.status === 'closing' ? 'Your report is being closed.'
          : report.status === 'reopening' ? 'Your saved report is being reopened in the same private channel.'
            : 'Your private bug report is here:';
      return { text: status, channelId: report.channelId };
    } catch (error) {
      const code = safeCode(error);
      const status = code === 'SAVED_CHANNEL_UNAVAILABLE' || Number(error?.code) === 10003
        ? 'Your saved bug-report channel is no longer available. Your report record is preserved. Ask a server administrator to check it.'
        : code === 'MESSAGE_UNAVAILABLE' ? 'The original bug-report message is no longer available. Your report record is preserved. Ask a server administrator to check it.'
          : ['PRIVATE_CHANNEL_CONFLICT', 'MESSAGE_CONFLICT'].includes(code)
            ? 'Your report’s original private channel or message has changed and could not be verified. Your record is preserved. Ask a server administrator to check its privacy and original message.'
            : 'Your saved report could not be checked right now. No report was changed. Try My Report again shortly, or ask a server administrator for help.';
      return { text: status };
    }
  });
  return answer(interaction, result.text, result.channelId);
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
  return { form, current: active ? await currentReport(dir, interaction.client, interaction.user.id) : null };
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
    const prior = await readJson(recordPath(dir, id), MAX_RECORD_BYTES);
    if (prior) {
      const report = validateReport(prior, id);
      if (report.openerId !== interaction.user.id || report.guildId !== state.guildId || report.sourceChannelId !== state.channelId) throw problem('GUILD_BINDING_CONFLICT');
    } else {
      const report = {
      schema: 1, version: BUG_REPORT_VERSION, guildId: state.guildId, sourceChannelId: state.channelId,
      openerId: interaction.user.id, nonce: id, ...values, createdAt: new Date(now(options)).toISOString(), files,
      status: 'preparing', channelId: null, channelAttempted: false, messageId: null,
      messageAttempted: false, closeRequestedBy: null, workflow: freshWorkflow(),
      };
      appendHistory(report, 'opened', interaction.user.id, options);
      await saveReport(dir, report);
    }
    // Record first, then consume the one-time form and reserve the active slot.
    // No Discord mutation occurs until both durable writes have completed.
    state.active[interaction.user.id] = id;
    delete state.forms[interaction.user.id];
    active = id;
  });
  const report = await resumeReport(dir, interaction.client, active, options);
  await showCurrent(dir, interaction, report);
}
async function actionRecord(dir, interaction, id, options, administratorOnly = false) {
  let context = await bound(dir, interaction.client);
  let report = await reportRecord(dir, id, context.state);
  verifyTicketInteraction(interaction, report, context.guild);
  if (administratorOnly && !staff(interaction, context.guild)) throw problem('ACTION_FORBIDDEN');
  // Settle already-authorized work before deciding whether this is a newer
  // action. Reopen intent and its ordering watermark share one durable write.
  if (context.state.pendingReopens?.[report.openerId]?.reportNonce === id || ['closing', 'reopening'].includes(report.status)) {
    report = await resumeReportLocked(dir, interaction.client, id, { ...options, refreshUi: false });
    context = await bound(dir, interaction.client);
  }
  if (workflow(report).lastActionId && BigInt(interaction.id) <= BigInt(workflow(report).lastActionId)) {
    await answer(interaction, 'That report action was already handled. Please use its current report buttons.', report.channelId);
    return null;
  }
  return { ...context, report };
}
async function closeReport(dir, interaction, id, options, acknowledgement) {
  await lock(dir + ':report:' + id, async () => {
    const ack = await acknowledgement; if (ack) throw ack;
    const context = await actionRecord(dir, interaction, id, options); if (!context) return;
    const { state, report, guild } = context;
    if (!['open', 'closed'].includes(report.status)) throw problem('REPORT_BUSY');
    const channel = await ticketChannel(dir, interaction.client, report, report.status === 'closed');
    await existingMessage(channel, report.messageId, interaction.client.user.id, id);
    const assertAccess = await authorizeTicket(dir, interaction, report, guild);
    assertAccess();
    if (report.status === 'closed') {
      workflow(report).lastActionId = interaction.id; await saveReport(dir, report);
      return answer(interaction, 'This report is already closed.');
    }
    if (state.active[report.openerId] !== id) throw problem('FORM_INVALID');
    const closing = { ...report, status: 'closing', closeRequestedBy: interaction.user.id, transitionId: randomNonce(),
      workflow: { ...workflow(report), lastActionId: interaction.id } };
    assertTransitionBudget(closing, 'closed', options);
    Object.assign(report, closing);
    await saveReport(dir, report);
    await finishClose(dir, interaction.client, report, options);
    await answer(interaction, 'Report closed. The private channel has been kept as a read-only archive.', report.channelId);
  });
}
function verifyTicketInteraction(interaction, report, guild) {
  if (report.guildId !== interaction.guildId || report.channelId !== interaction.channelId ||
      report.messageId !== interaction.message?.id || !owned(interaction.message, interaction.client.user.id, report.nonce)) throw problem('FORM_INVALID');
  if (!canUseTicket(interaction, report, guild)) throw problem('ACTION_FORBIDDEN');
}
function validateActionForm(form) {
  if (!object(form) || form.schema !== 1 || !nonce(form.nonce) || !nonce(form.reportNonce) ||
      !snowflake(form.userId) || !snowflake(form.guildId) || !snowflake(form.channelId) || !snowflake(form.messageId) ||
      !['request_info', 'add_details'].includes(form.action) || !Number.isSafeInteger(form.expiresAt) || form.expiresAt < 0 ||
      typeof form.consumed !== 'boolean') throw problem('FORM_INVALID');
  return form;
}
function checkActionForm(form, interaction, id, options) {
  validateActionForm(form);
  if (form.nonce !== id || form.userId !== interaction.user.id || form.guildId !== interaction.guildId ||
      form.channelId !== interaction.channelId || form.messageId !== interaction.message.id || form.consumed) throw problem('FORM_INVALID');
  if (form.expiresAt <= now(options)) throw problem('FORM_EXPIRED');
  return form;
}
async function openActionForm(dir, interaction, reportId, action, options) {
  const { state, guild } = await bound(dir, interaction.client);
  const report = await reportRecord(dir, reportId, state);
  verifyTicketInteraction(interaction, report, guild);
  if (action === 'request_info' && !staff(interaction, guild)) throw problem('ACTION_FORBIDDEN');
  if (report.status !== 'open' || state.active[report.openerId] !== reportId) throw problem('REPORT_BUSY');
  if (workflow(report).history.length >= MAX_HISTORY - 1) throw problem('HISTORY_LIMIT');
  const form = {
    schema: 1, nonce: randomNonce(), reportNonce: reportId, userId: interaction.user.id,
    guildId: interaction.guildId, channelId: interaction.channelId, messageId: interaction.message.id,
    action, expiresAt: now(options) + FORM_TTL, consumed: false,
  };
  // This lock never waits for a report's Discord operations: only a small local
  // nonce file is read/written here, preserving the initial modal deadline.
  await lock(dir + ':action:' + interaction.user.id, () => saveJson(actionPath(dir, interaction.user.id), form));
  return form;
}
async function submitActionForm(dir, interaction, id, options) {
  const initial = checkActionForm(await readJson(actionPath(dir, interaction.user.id), 4096), interaction, id, options);
  const text = interaction.fields.getTextInputValue('note');
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_NOTE) throw problem('FORM_INVALID');
  await lock(dir + ':report:' + initial.reportNonce, async () => {
    const { state, guild } = await bound(dir, interaction.client);
    const report = await reportRecord(dir, initial.reportNonce, state);
    verifyTicketInteraction(interaction, report, guild);
    if (initial.action === 'request_info' && !staff(interaction, guild)) throw problem('ACTION_FORBIDDEN');
    if (report.status !== 'open' || state.active[report.openerId] !== report.nonce) throw problem('REPORT_BUSY');
    const channel = await ticketChannel(dir, interaction.client, report, false);
    await existingMessage(channel, report.messageId, interaction.client.user.id, report.nonce);
    // A prior durable note can finish its summary/consumed-form recovery.
    // Only a new staff note needs fresh authority for another mutation.
    const assertAccess = !workflow(report).history.some(entry => entry.id === id)
      ? await authorizeTicket(dir, interaction, report, guild, initial.action === 'request_info') : null;
    await lock(dir + ':action:' + interaction.user.id, async () => {
      const form = checkActionForm(await readJson(actionPath(dir, interaction.user.id), 4096), interaction, id, options);
      if (form.reportNonce !== report.nonce || form.action !== initial.action) throw problem('FORM_INVALID');
      const value = workflow(report);
      const recorded = value.history.find(entry => entry.id === id);
      if (recorded) {
        if (recorded.actorId !== interaction.user.id || recorded.kind !== form.action) throw problem('STATE_INVALID');
      } else {
        assertAccess();
        appendHistory(report, form.action, interaction.user.id, options, text.trim(), id);
        if (form.action === 'request_info') value.stage = 'waiting_on_member';
        else if (interaction.user.id === report.openerId) value.stage = value.assigneeId ? 'in_review' : 'open';
        assertOpenUpdateBudget(report, options);
        // Persist the note before consuming its form. If the second write is
        // interrupted, the same history ID prevents another copy on retry.
        await saveReport(dir, report);
      }
      form.consumed = true;
      await saveJson(actionPath(dir, interaction.user.id), form);
    });
    await renderSummary(dir, interaction.client, report, channel, false);
    await answer(interaction, initial.action === 'request_info' ?
      'Your question is saved in the report. The member can reply with Add Details.' :
      'Your update is saved in the report and its downloadable history.', report.channelId);
  });
}
async function claimReport(dir, interaction, id, options, release = false, acknowledgement) {
  await lock(dir + ':report:' + id, async () => {
    const ack = await acknowledgement; if (ack) throw ack;
    const context = await actionRecord(dir, interaction, id, options, true); if (!context) return;
    const { state, report, guild } = context;
    if (report.status !== 'open' || state.active[report.openerId] !== id) throw problem('REPORT_BUSY');
    const channel = await ticketChannel(dir, interaction.client, report, false);
    await existingMessage(channel, report.messageId, interaction.client.user.id, id);
    const assertAccess = await authorizeTicket(dir, interaction, report, guild, true);
    assertAccess();
    const value = workflow(report);
    if (value.assigneeId && value.assigneeId !== interaction.user.id) throw problem('CLAIM_CONFLICT');
    // Claim and release are directional. A repeated/stale Claim click cannot
    // accidentally release work that this administrator just claimed.
    if ((!release && value.assigneeId === interaction.user.id) || (release && !value.assigneeId)) {
      value.lastActionId = interaction.id; await saveReport(dir, report);
      if (renderPending(report)) await renderSummary(dir, interaction.client, report, channel, false);
      return answer(interaction, release ? 'This report is already unassigned.' : 'This report is already assigned to you.');
    }
    const claim = !release;
    appendHistory(report, claim ? 'claimed' : 'released', interaction.user.id, options);
    value.assigneeId = claim ? interaction.user.id : null;
    value.lastActionId = interaction.id;
    if (value.stage !== 'waiting_on_member') value.stage = claim ? 'in_review' : 'open';
    assertOpenUpdateBudget(report, options);
    await saveReport(dir, report);
    await renderSummary(dir, interaction.client, report, channel, false);
    await answer(interaction, claim ? 'This report is now assigned to you.' : 'You released this report. Another administrator can claim it.');
  });
}
async function reopenReport(dir, interaction, id, options, acknowledgement) {
  await lock(dir + ':report:' + id, async () => {
    const ack = await acknowledgement; if (ack) throw ack;
    const context = await actionRecord(dir, interaction, id, options); if (!context) return;
    const { report, guild } = context;
    if (report.status === 'open') {
      const channel = await ticketChannel(dir, interaction.client, report, false);
      await existingMessage(channel, report.messageId, interaction.client.user.id, id);
      const assertAccess = await authorizeTicket(dir, interaction, report, guild);
      assertAccess();
      workflow(report).lastActionId = interaction.id; await saveReport(dir, report);
      return answer(interaction, 'This report is already open.', report.channelId);
    }
    if (report.status !== 'closed') throw problem('REPORT_BUSY');
    if (report.status === 'closed') {
      if (workflow(report).history.length >= MAX_HISTORY - 1) throw problem('HISTORY_LIMIT');
      const channel = await ticketChannel(dir, interaction.client, report, true);
      await existingMessage(channel, report.messageId, interaction.client.user.id, id);
      const assertAccess = await authorizeTicket(dir, interaction, report, guild);
      const intent = await updateState(dir, interaction.client, current => {
        assertAccess();
        if (current.active[report.openerId] && current.active[report.openerId] !== id) throw problem('REPORT_LIMIT');
        if (!current.active[report.openerId] && Object.keys(current.active).length >= 500) throw problem('REPORT_LIMIT');
        current.pendingReopens ||= {};
        const saved = current.pendingReopens[report.openerId];
        const next = saved || { reportNonce: id, actorId: interaction.user.id, eventId: randomNonce(), interactionId: interaction.id };
        if (next.reportNonce !== id) throw problem('STATE_INVALID');
        assertTransitionBudget(report, 'reopened', options, next);
        // Intent and the one-active-report reservation share one atomic write.
        current.active[report.openerId] = id;
        current.pendingReopens[report.openerId] = next;
        return next;
      });
      report.status = 'reopening'; report.reopenRequestedBy = intent.actorId; report.transitionId = intent.eventId;
      workflow(report).lastActionId = intent.interactionId || interaction.id;
      await saveReport(dir, report);
    }
    await finishReopen(dir, interaction.client, report, options);
    await answer(interaction, 'Report reopened. You can continue in the same private channel.', report.channelId);
  });
}
async function downloadReport(dir, interaction, id, options) {
  await lock(dir + ':report:' + id, async () => {
    const { state, guild } = await bound(dir, interaction.client);
    const report = await reportRecord(dir, id, state);
    verifyTicketInteraction(interaction, report, guild);
    if (!['open', 'closed'].includes(report.status)) throw problem('REPORT_BUSY');
    const channel = await ticketChannel(dir, interaction.client, report, report.status === 'closed');
    await existingMessage(channel, report.messageId, interaction.client.user.id, id);
    const assertAccess = await authorizeTicket(dir, interaction, report, guild);
    const file = buildBugReportExport(report, { exportedAt: new Date(now(options)) });
    const payload = buildBugReportStatus({ message: 'Your report export includes the form, attachment details and actions recorded with the report buttons. Messages typed directly in the channel are not included.' });
    payload.flags = MessageFlags.IsComponentsV2;
    payload.components.push(new FileBuilder().setURL('attachment://' + file.name).toJSON());
    payload.files = [file];
    assertAccess();
    await interaction.editReply(payload);
  });
}
async function handleBugReportInteraction(interaction, options = {}) {
  const id = interaction?.customId;
  const modal = interaction?.isModalSubmit?.() && typeof id === 'string' && id.startsWith(IDS.submitPrefix) && nonce(id.slice(IDS.submitPrefix.length));
  const actionModal = interaction?.isModalSubmit?.() && typeof id === 'string' && id.startsWith(IDS.actionSubmitPrefix) && nonce(id.slice(IDS.actionSubmitPrefix.length));
  const ticketRoute = interaction?.isButton?.() && typeof id === 'string' ? [
    ['close', IDS.closePrefix], ['claim', IDS.claimPrefix], ['release', IDS.releasePrefix], ['info', IDS.infoPrefix],
    ['details', IDS.detailsPrefix], ['download', IDS.downloadPrefix], ['reopen', IDS.reopenPrefix],
  ].find(([, prefix]) => id.startsWith(prefix) && nonce(id.slice(prefix.length))) : null;
  const reportId = ticketRoute ? id.slice(ticketRoute[1].length) : null;
  const panel = interaction?.isButton?.() && PANEL_IDS.has(id);
  if ((!modal && !actionModal && !ticketRoute && !panel) || !snowflake(interaction.guildId) || !snowflake(interaction.channelId) ||
      !snowflake(interaction.id) || !snowflake(interaction.user?.id) || interaction.deferred || interaction.replied ||
      !snowflake(interaction.client?.user?.id)) return false;
  if (actionModal) {
    if (interaction.message?.author?.id !== interaction.client.user.id || interaction.message.webhookId || interaction.message.webhook_id) return false;
  } else if (!owned(interaction.message, interaction.client.user.id, reportId || undefined)) return false;
  let dir;
  let acknowledgementStarted = false;
  let acknowledgementConfirmed = false;
  const acknowledge = async action => {
    acknowledgementStarted = true;
    await action();
    acknowledgementConfirmed = true;
  };
  try {
    dir = dataDirectory(options);
    const opensModal = id === IDS.report || ['info', 'details'].includes(ticketRoute?.[0]);
    // Every non-modal-opening action acknowledges privately before disk or
    // network I/O; modal opening uses only bounded local reads and nonce writes.
    if (!opensModal) {
      const acknowledgement = acknowledge(() => interaction.deferReply({ flags: MessageFlags.Ephemeral })).then(() => null, error => error);
      const action = ticketRoute?.[0];
      // Reserve per-report ordering immediately, while independent initial ACKs
      // run. No private mutation starts until its own ACK succeeds.
      if (action === 'close') { await closeReport(dir, interaction, reportId, options, acknowledgement); return true; }
      if (action === 'claim' || action === 'release') { await claimReport(dir, interaction, reportId, options, action === 'release', acknowledgement); return true; }
      if (action === 'reopen') { await reopenReport(dir, interaction, reportId, options, acknowledgement); return true; }
      const ack = await acknowledgement; if (ack) throw ack;
    }
    const { state } = await bound(dir, interaction.client);
    if (!state || state.guildId !== interaction.guildId ||
        ((panel || modal) && (state.channelId !== interaction.channelId || state.panel.messageId !== interaction.message.id))) {
      if (interaction.deferred) await answer(interaction, 'This form is no longer available. Open a new form from the Bug Reports panel.');
      return false;
    }
    if (modal) await submitForm(dir, interaction, id.slice(IDS.submitPrefix.length), options);
    else if (actionModal) await submitActionForm(dir, interaction, id.slice(IDS.actionSubmitPrefix.length), options);
    else if (ticketRoute) {
      const route = ticketRoute[0];
      if (route === 'download') await downloadReport(dir, interaction, reportId, options);
      else {
        const action = route === 'info' ? 'request_info' : 'add_details';
        const form = await openActionForm(dir, interaction, reportId, action, options);
        await acknowledge(() => interaction.showModal(buildBugReportActionModal({ nonce: form.nonce, action })));
      }
    }
    else if (id === IDS.report) {
      const { form, current } = await openForm(dir, interaction, options);
      if (current) {
        await acknowledge(() => interaction.deferReply({ flags: MessageFlags.Ephemeral }));
        await showCurrent(dir, interaction, current);
      } else await acknowledge(() => interaction.showModal(buildBugReportModal({ nonce: form.nonce })));
    }
    else if (id === IDS.mine) {
      await showCurrent(dir, interaction, await currentReport(dir, interaction.client, interaction.user.id, true));
    } else if (id === IDS.tips) {
      const payload = buildReportingTips(); payload.flags = MessageFlags.IsComponentsV2;
      await interaction.editReply(payload);
    } else if (id === IDS.visitGame) {
      const game = await getConfiguredGame(interaction.client, { dataDir: dir });
      if (game) {
        const reply = buildGameLink(game.url);
        reply.flags = MessageFlags.IsComponentsV2;
        await interaction.editReply(reply);
      } else await interaction.editReply({ content: 'Game will be available soon.', allowedMentions: { parse: [] } });
    }
  } catch (error) {
    if ((acknowledgementStarted && !acknowledgementConfirmed) || interaction.replied) return true;
    const code = safeCode(error);
    const message = code === 'STATE_INVALID' && [IDS.mine, IDS.report].includes(id)
      ? 'Your saved report reference could not be verified. No report was replaced or reset. Ask a server administrator to check it.'
      : ['FORM_INVALID', 'FORM_EXPIRED'].includes(code) ?
      'This form is invalid, already used, or expired. Please open a fresh form using the report buttons.' :
      ['ATTACHMENT_INVALID', 'ATTACHMENT_TOO_LARGE', 'ATTACHMENT_UNAVAILABLE'].includes(code) ?
        'Use up to 3 Discord uploads with a combined size of at most 8 MiB. Please open a new form and try again.' :
      code === 'ACTION_FORBIDDEN' ? 'This action is not available to your account. Claiming reports and requesting information are administrator actions.' :
      code === 'ADMIN_REQUIRED' ? 'You no longer have current server administrator access. No new staff action or private export was released.' :
      code === 'ADMIN_STATE_UNCERTAIN' ? 'Current administrator access could not be verified. No new staff action or private export was released. Try again from the original report.' :
      code === 'CLAIM_CONFLICT' ? 'Another administrator has claimed this report. They can release it when they finish.' :
      code === 'REPORT_LIMIT' ? 'Only one report can be active per member. Use My Report and close the current report before reopening another one.' :
      code === 'HISTORY_LIMIT' ? 'This report has reached its update limit. You can still download and close it. Please open a new report for further updates.' :
      code === 'REPORT_RECORD_CAPACITY' ? 'This report cannot safely save another update. Its saved record and any pending action are preserved. Ask a server administrator to check its stored data.' :
      code === 'REPORT_BUSY' ? 'This report is closed or is being updated. Please use its current report buttons and try again.' :
        'Your request could not be completed yet. Please check My Report before submitting another report.';
    await answer(interaction, message).catch(() => {});
  }
  return true;
}

module.exports = { provisionBugReports, handleBugReportInteraction };

'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { ApplicationCommandManager, ApplicationCommandType, ChannelType, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const { dataDirectory, readJson, writeJson, lock, problem, safeCode, snowflake, nonce, object, now, loadLayout, isOwnedInteractionReply, componentIds } = require('./community-core.cjs');
const { readEmojiIds } = require('./community-theme.cjs');
const { assertCurrentAdministrator } = require('./admin-authority.cjs');
const { isGatewayReady } = require('./gateway-state.cjs');
const { readReleaseVersion } = require('./release-info.cjs');
const { inspectSetup, SETUP_TIMEOUT_MS } = require('./setup-diagnostics.cjs');
const { HEALTH_VERSION: VERSION, HEALTH_PREFIX: PREFIX, HEALTH_PERMISSIONS_PREFIX: PERMISSIONS_PREFIX,
  HEALTH_OVERVIEW_PREFIX: OVERVIEW_PREFIX, HEALTH_SETUP_PREFIX: SETUP_PREFIX, buildHealthDashboard, buildHealthNotice } = require('./server-health-content.cjs');

const COMMAND = Object.freeze({ type: ApplicationCommandType.ChatInput, name: 'server-status',
  description: 'View private Pet Crackers bot and server-system health.', defaultMemberPermissions: P.Administrator,
  nsfw: false, options: [] });
const STATUS_FILES = Object.freeze([
  ['server-layout-status.json', 'Channel layout'], ['emoji-import-status.json', 'Custom emoji pack'],
  ['level-roles-status.json', 'Level roles'], ['community-panel-status.json', 'Rules & information'],
  ['bug-reports-status.json', 'Bug reports'], ['applications-status.json', 'Applications'],
  ['support-desk-status.json', 'Support Desk'],
  ['member-hub-status.json', 'Member hub & opt-in roles'], ['leveling-status.json', 'XP & ranks'],
  ['suggestions-status.json', 'Suggestions'], ['giveaways-status.json', 'Giveaways'],
  ['game-stats-status.json', 'Roblox live statistics'], ['server-guard-status.json', 'Honeypot & security'],
  ['game-codes-status.json', 'Game Codes'],
]);
const MAX_STATUS_BYTES = 128 * 1024;
const MAX_REPORT_AGE = 5 * 60_000;
const FUTURE_REPORT_TOLERANCE = 60_000;
// These provisioners intentionally stop after successful setup. Their saved
// success is historical configuration evidence, not a recurring liveness probe.
const ONE_TIME_STATUS_FILES = new Set(['server-layout-status.json', 'emoji-import-status.json', 'level-roles-status.json']);
const VIEW_TTL = 15 * 60_000;
const PERMISSION_CACHE_MS = 30_000;
const PERMISSION_TIMEOUT_MS = 6000;
const permissionCache = new WeakMap();
const setupCache = new WeakMap();
const PERMISSION_ERRORS = new Set(['MISSING_PERMISSIONS', 'DISCORD_PERMISSION_DENIED', 'AUTOMOD_PERMISSION_DENIED']);
const PUBLIC_PERMISSIONS = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory];
const TICKET_PERMISSIONS = [...PUBLIC_PERMISSIONS, P.AttachFiles, P.ManageChannels, P.ManageRoles,
  P.CreatePublicThreads, P.CreatePrivateThreads, P.SendMessagesInThreads];
const PERMISSION_LABELS = Object.freeze([
  [P.ManageRoles, 'Manage Roles'], [P.ManageChannels, 'Manage Channels'], [P.ManageGuild, 'Manage Server'],
  [P.CreateGuildExpressions, 'Create Expressions'], [P.ViewChannel, 'View Channel'], [P.SendMessages, 'Send Messages'],
  [P.ReadMessageHistory, 'Read Message History'], [P.AttachFiles, 'Attach Files'], [P.EmbedLinks, 'Embed Links'],
  [P.ModerateMembers, 'Moderate Members'],
  [P.MentionEveryone, 'Mention Everyone'], [P.CreatePublicThreads, 'Create Public Threads'],
  [P.CreatePrivateThreads, 'Create Private Threads'], [P.SendMessagesInThreads, 'Send Messages in Threads'],
]);
// These are the capabilities checked by the corresponding feature modules.
// Only known permission failures activate a profile; healthy features are not
// scanned, and private ticket/category indexes are never opened here.
const PERMISSION_PROFILES = Object.freeze({
  'server-layout-status.json': { guild: [P.ManageChannels, ...PUBLIC_PERMISSIONS] },
  'emoji-import-status.json': { guild: [P.CreateGuildExpressions] },
  'level-roles-status.json': { guild: [P.ManageRoles] },
  'community-panel-status.json': { channel: ['rules', 'Rules'] },
  'bug-reports-status.json': { guild: TICKET_PERMISSIONS, channel: ['bug-reports', 'Bug Reports'] },
  'applications-status.json': { guild: TICKET_PERMISSIONS, channel: ['support', 'Support'] },
  'support-desk-status.json': { guild: TICKET_PERMISSIONS, channel: ['support', 'Support'] },
  'member-hub-status.json': { guild: [P.ManageRoles], channel: ['welcome', 'Welcome'] },
  'leveling-status.json': { guild: [P.ManageRoles] },
  'suggestions-status.json': { channel: ['suggestions', 'Suggestions'] },
  'giveaways-status.json': { channel: ['giveaways', 'Giveaways'] },
  'game-stats-status.json': { channel: ['updates', 'Updates'] },
  'server-guard-status.json': { guild: [...TICKET_PERMISSIONS, P.EmbedLinks, P.MentionEveryone] },
  'game-codes-status.json': { channel: ['codes', 'Game Codes'] },
});
const EXTRA_CODES = ['COMMAND_NAME_CONFLICT', 'SAVED_COMMAND_UNAVAILABLE', 'COMMAND_STATE_UNCERTAIN', 'BOT_BINDING_CONFLICT',
  'ACTION_FORBIDDEN', 'ADMIN_REQUIRED', 'ADMIN_STATE_UNCERTAIN', 'VIEW_INVALID', 'VIEW_EXPIRED'];
const RUNNER_STATES = new Set(['online', 'offline', 'starting', 'preparing', 'recovering', 'restarting', 'rollback', 'stopping', 'stopped', 'error']);
const HELP = Object.freeze({
  MISSING_PERMISSIONS: 'Check the bot’s permissions in the affected channel.',
  DISCORD_PERMISSION_DENIED: 'Check the bot’s server and channel permissions.',
  ROLE_HIERARCHY: 'Move the bot’s role above the roles it must assign.',
  ROLE_STATE_UNCERTAIN: 'Discord role evidence could not be verified; the saved setup and permissions are preserved.',
  ROLE_NAME_CONFLICT: 'Review duplicate, managed or privileged role names.',
  ROLE_ACCESS_CONFLICT: 'Review this role’s channel permission overrides before automatic assignment.',
  SAVED_ROLE_UNAVAILABLE: 'A saved role is missing; automatic replacement is blocked.',
  LEVEL_ROLES_PENDING: 'Waiting for the seven saved level roles.',
  LAYOUT_PENDING: 'Waiting for the saved server and channel setup.',
  SAVED_CHANNEL_UNAVAILABLE: 'A saved channel is missing or inaccessible.',
  PRIVATE_CHANNEL_CONFLICT: 'Channel privacy changed; review its permissions.',
  CHANNEL_TYPE_CONFLICT: 'A saved channel has an unexpected type.',
  MESSAGE_UNAVAILABLE: 'A saved message was removed; it will not be recreated automatically.',
  PANEL_MESSAGE_UNAVAILABLE: 'The saved panel was removed; automatic reposting is blocked.',
  MESSAGE_CREATE_UNCERTAIN: 'Checking an uncertain send before allowing another post.',
  CATEGORY_CREATE_UNCERTAIN: 'Checking an uncertain category creation; no duplicate is created.',
  CHANNEL_CREATE_UNCERTAIN: 'Checking an uncertain channel creation; no duplicate is created.',
  CHANNEL_STATE_UNCERTAIN: 'Discord channel evidence is incomplete; the saved setup is preserved.',
  EMOJI_CREATE_UNCERTAIN: 'Checking an uncertain emoji upload; no duplicate is created.',
  EMOJI_STATE_UNCERTAIN: 'Discord emoji evidence is incomplete; the saved icon pack is preserved.',
  ROLE_CREATE_UNCERTAIN: 'Checking an uncertain role creation; no duplicate is created.',
  ROLE_CHANGE_PENDING: 'Saved role selections are waiting for their next safe retry.',
  HISTORY_UNCERTAIN: 'Discord history could not be verified; retrying safely.',
  STATE_INVALID: 'Saved setup data needs review; it has not been reset.',
  STATE_WRITE_FAILED: 'Persistent storage could not be updated; retrying safely.',
  GUILD_BINDING_CONFLICT: 'The saved server binding conflicts with the current setup.',
  BOT_BINDING_CONFLICT: 'The saved bot binding does not match this instance.',
  COMMAND_NAME_CONFLICT: 'A command name or definition conflicts with saved setup.',
  SAVED_COMMAND_UNAVAILABLE: 'A saved command was removed; automatic recreation is blocked.',
  ROBLOX_RATE_LIMITED: 'Roblox rate-limited the request; cached data is kept.',
  ROBLOX_UNAVAILABLE: 'Roblox could not be reached; cached data is kept.',
  GAME_NOT_CONNECTED: 'Use Connect Game in the Updates channel.',
  GAME_NOT_CONFIGURED: 'Use Connect Game in the Updates channel.',
  RULE_NAME_CONFLICT: 'Review the existing AutoMod rule with this name.',
  AUTOMOD_PERMISSION_DENIED: 'Check Manage Server and AutoMod permissions.',
  SUPPORT_PENDING: 'Waiting for the Support Desk setup to finish.',
  SUPPORT_CAPACITY: 'Support capacity is full; existing tickets are preserved.',
  SUPPORT_BUSY: 'A saved ticket transition is being checked automatically.',
  SUPPORT_CHANNEL_CONFLICT: 'Review Support Desk channel privacy and the saved setup.',
  SUPPORT_CREATE_UNCERTAIN: 'Checking an uncertain support channel creation; no duplicate is created.',
  REPORT_RECORD_CAPACITY: 'A report cannot safely save its next action. Review stored data; records and pending actions are preserved.',
  CODE_DUPLICATE: 'This game code already exists; choose a different code.',
  CODE_LIMIT: 'The active code limit has been reached; close an existing code before adding another.',
  CODE_CAPACITY: 'Code storage is full; existing entries are preserved.',
  CODE_CLOSED: 'This code has already expired or been closed.',
  INTEGRITY_CHECK_PENDING: 'Checking saved entries in bounded batches; new entries resume after verification.',
});

function statePath(dir) { return path.join(dir, 'server-health.json'); }
function viewPath(dir, userId) {
  if (!snowflake(userId)) throw problem('VIEW_INVALID');
  return path.join(dir, 'server-health', 'views', userId + '.json');
}
function viewMessageIds(id, page) {
  return [PREFIX + id, ...[['overview', OVERVIEW_PREFIX], ['permissions', PERMISSIONS_PREFIX], ['setup', SETUP_PREFIX]]
    .filter(([key]) => key !== page).map(([, prefix]) => prefix + id)];
}
function isHealthMessage(message, botId, id) {
  // Old refresh-only views remain usable through their existing short expiry.
  return [[PREFIX + id], [PREFIX + id, PERMISSIONS_PREFIX + id], [PREFIX + id, OVERVIEW_PREFIX + id],
    ...['overview', 'permissions', 'setup'].map(page => viewMessageIds(id, page))]
    .some(ids => isOwnedInteractionReply(message, botId, ids));
}
function isoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  const normalized = new Date(parsed).toISOString();
  // Date.parse normalizes impossible dates such as February 30. A diagnostic
  // must not turn corrupted time evidence into a plausible successful check.
  return normalized === (value.includes('.') ? value : value.replace('Z', '.000Z')) ? normalized : null;
}
function administrator(interaction, guild) {
  return interaction.user?.id === guild?.ownerId || interaction.memberPermissions?.has(P.Administrator) === true;
}
function helpFor(code) { return typeof code === 'string' && Object.hasOwn(HELP, code) ? HELP[code] : null; }
function releaseVersion(value) { return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value); }
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (!object(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, sorted(value[key])]));
}
function commandSignature(command) {
  const value = ApplicationCommandManager.transformCommand({
    type: command.type, name: command.name, description: command.description, options: command.options,
    defaultMemberPermissions: command.defaultMemberPermissions ?? command.default_member_permissions ?? null,
    nsfw: command.nsfw, nameLocalizations: command.nameLocalizations ?? command.name_localizations,
    descriptionLocalizations: command.descriptionLocalizations ?? command.description_localizations,
    contexts: command.contexts, integrationTypes: command.integrationTypes ?? command.integration_types,
    handler: command.handler,
  });
  return crypto.createHash('sha256').update(JSON.stringify(sorted({
    type: value.type ?? ApplicationCommandType.ChatInput, name: value.name, description: value.description,
    options: value.options ?? [], default_member_permissions: value.default_member_permissions ?? null,
    nsfw: value.nsfw ?? false, name_localizations: value.name_localizations ?? {},
    description_localizations: value.description_localizations ?? {}, contexts: value.contexts ?? [],
    integration_types: value.integration_types ?? [], handler: value.handler ?? null,
  }))).digest('hex');
}
function validateState(state, context) {
  if (!object(state) || state.schema !== 1 || state.version !== VERSION || !snowflake(state.guildId) || !snowflake(state.botId) ||
      (state.commandId !== null && !snowflake(state.commandId)) ||
      (state.commandSignature !== null && (typeof state.commandSignature !== 'string' || !/^[a-f0-9]{64}$/.test(state.commandSignature))) ||
      ((state.commandId === null) !== (state.commandSignature === null))) throw problem('STATE_INVALID');
  if (state.guildId !== context.guild.id) throw problem('GUILD_BINDING_CONFLICT');
  if (state.botId !== context.botId) throw problem('BOT_BINDING_CONFLICT');
  return state;
}
async function bound(client, dir, create = false) {
  const context = await loadLayout(client, dir);
  const raw = await readJson(statePath(dir), 8192);
  let state;
  if (raw === null) {
    if (!create) throw problem('LAYOUT_PENDING');
    state = { schema: 1, version: VERSION, guildId: context.guild.id, botId: context.botId, commandId: null, commandSignature: null };
    await writeJson(statePath(dir), state);
  } else state = validateState(raw, context);
  return { ...context, state };
}
async function dashboardContext(client, dir) {
  try { return await bound(client, dir); }
  catch (error) {
    if (!['LAYOUT_PENDING', 'STATE_INVALID'].includes(error?.code)) throw error;
    // Diagnostics must stay usable when the very setup being diagnosed is
    // missing or corrupt. Only an existing independently validated health
    // command binding may supply a read-only context; never create or repair it.
    const raw = await readJson(statePath(dir), 8192);
    if (!object(raw) || !snowflake(raw.guildId) || !snowflake(client.user?.id)) throw problem('STATE_INVALID');
    const guild = client.guilds.cache.get(raw.guildId);
    if (!guild || guild.id !== raw.guildId || guild.available === false) throw problem('SAVED_GUILD_UNAVAILABLE');
    const context = { layout: null, guild, botId: client.user.id };
    const state = validateState(raw, context);
    if (!state.commandId || !state.commandSignature) throw problem('LAYOUT_PENDING');
    return { ...context, state, layoutIssue: error.code };
  }
}
function commandBelongs(command, context) {
  return command && snowflake(command.id) && command.applicationId === context.botId && command.guildId === context.guild.id;
}
async function provisionServerHealth(client, options = {}) {
  const dir = dataDirectory(options);
  return lock(dir + ':server-health-command', async () => {
    const result = { status: 'pending', version: VERSION, created: false, updated: false };
    try {
      const context = await bound(client, dir, true);
      result.guildId = context.guild.id;
      const commands = await context.guild.commands.fetch();
      if (!commands || typeof commands.values !== 'function') throw problem('COMMAND_STATE_UNCERTAIN');
      const matches = [...commands.values()].filter(command => command?.name === COMMAND.name);
      if (matches.length > 1 || matches.some(command => !commandBelongs(command, context))) throw problem('COMMAND_NAME_CONFLICT');
      let command = matches[0];
      if (context.state.commandId && !command) throw problem('SAVED_COMMAND_UNAVAILABLE');
      if (context.state.commandId && command?.id !== context.state.commandId) throw problem('COMMAND_NAME_CONFLICT');
      const desired = commandSignature(COMMAND);
      if (command) {
        const actual = commandSignature(command);
        if (actual !== desired && actual !== context.state.commandSignature) throw problem('COMMAND_NAME_CONFLICT');
        if (actual !== desired) { command = await context.guild.commands.edit(command.id, COMMAND); result.updated = true; }
      } else { command = await context.guild.commands.create(COMMAND); result.created = true; }
      if (!commandBelongs(command, context) || command.name !== COMMAND.name || commandSignature(command) !== desired) throw problem('COMMAND_STATE_UNCERTAIN');
      context.state.commandId = command.id;
      context.state.commandSignature = desired;
      await writeJson(statePath(dir), context.state);
      result.status = 'complete';
    } catch (error) { result.code = safeCode(error, EXTRA_CODES); }
    await writeJson(path.join(dir, 'server-health-status.json'), { ...result, updatedAt: new Date(now(options)).toISOString() }).catch(() => {});
    return result;
  });
}
async function statusProjection(dir, filename, label, guildId, timestamp) {
  let raw;
  try { raw = await readJson(path.join(dir, filename), MAX_STATUS_BYTES); }
  catch { return { row: { label, phase: 'unavailable', checkedAt: null, help: 'The last status report could not be read.' }, probe: null }; }
  if (!raw) return { row: { label, phase: 'waiting', checkedAt: null, help: 'Waiting for the first feature check.' }, probe: null };
  if ((raw.guildId !== undefined && raw.guildId !== null && raw.guildId !== guildId) ||
      !['complete', 'pending'].includes(raw.status) || !isoDate(raw.updatedAt)) {
    return { row: { label, phase: 'unavailable', checkedAt: null, help: 'The status report is invalid or belongs to another server.' }, probe: null };
  }
  const checkedAt = isoDate(raw.updatedAt);
  const phase = raw.status === 'complete' && !raw.code ? 'ready' : 'attention';
  const row = { label, phase, checkedAt, help: phase === 'ready' ? '' : helpFor(raw.code) || 'The feature is waiting and will retry automatically.' };
  if (phase === 'ready' && ONE_TIME_STATUS_FILES.has(filename)) row.phase = 'configured';
  if (filename === 'game-stats-status.json' && raw.connected === false &&
      (!raw.code || ['GAME_NOT_CONNECTED', 'GAME_NOT_CONFIGURED'].includes(raw.code))) {
    row.phase = 'disconnected'; row.help = 'Use Connect Game in the Updates channel.';
  }
  if (['giveaways-status.json', 'game-codes-status.json'].includes(filename) && raw.code === 'INTEGRITY_CHECK_PENDING' &&
      Number.isSafeInteger(raw.integrityRemaining) && raw.integrityRemaining >= 0 && raw.integrityRemaining <= 1000) {
    row.help = `Checking saved entries: ${raw.integrityRemaining} remaining. New entries resume after verification.`;
  }
  if (filename === 'member-hub-status.json' && raw.code === 'ROLE_CHANGE_PENDING' &&
      Number.isSafeInteger(raw.pendingRoles) && raw.pendingRoles > 0 && raw.pendingRoles <= 1000) {
    row.help = `Saved role selections awaiting a safe retry: ${raw.pendingRoles}. Existing selections are preserved.`;
  }
  if (filename === 'server-guard-status.json') {
    const protection = typeof raw.mentionProtection === 'string' ? raw.mentionProtection : null;
    const notes = {
      active: 'Native mention protection is active.',
      existing_rule_preserved: 'The existing native mention rule is preserved.',
      existing_rule_disabled: 'The existing native mention rule is disabled; staff settings are preserved.',
      changed_by_staff: 'Staff changed the native mention rule; their settings are preserved.',
      removed_by_staff: 'Staff removed the native mention rule; it has not been recreated.',
      external_rule_removed: 'The pre-existing native mention rule was removed; it has not been replaced.',
      permission_required: 'Mention protection needs the Manage Server permission.',
    };
    const note = protection === 'pending'
      ? 'Mention protection: ' + (helpFor(raw.mentionProtectionCode) || 'waiting for a successful check.')
      : Object.hasOwn(notes, protection) ? notes[protection] : null;
    if (['pending', 'permission_required'].includes(protection)) row.phase = 'attention';
    // Keep an unrelated honeypot/privacy failure visible even when the optional
    // mention rule also needs attention. Neither status substitutes for the other.
    if (note) row.help = [row.help, note].filter(Boolean).join(' ');
  }
  const reportedAt = Date.parse(checkedAt);
  if ((row.phase !== 'configured' && timestamp - reportedAt > MAX_REPORT_AGE) || reportedAt - timestamp > FUTURE_REPORT_TOLERANCE) {
    row.freshness = reportedAt > timestamp ? 'future' : 'overdue';
    row.phase = 'stale';
  }
  let profile = PERMISSION_ERRORS.has(raw.code) ? PERMISSION_PROFILES[filename] : null;
  const guardFailure = filename === 'server-guard-status.json' && !!profile;
  const incompleteScope = guardFailure && !['setup', 'moderation'].includes(raw.permissionScope);
  if (guardFailure && raw.permissionScope === 'moderation') profile = { guild: [P.ModerateMembers] };
  const mentionCheck = filename === 'server-guard-status.json' && (raw.mentionProtection === 'permission_required' ||
    (raw.mentionProtection === 'pending' && PERMISSION_ERRORS.has(raw.mentionProtectionCode)));
  const probe = profile || mentionCheck ? { feature: label, guild: [...new Set([...(profile?.guild || []),
    ...(mentionCheck ? [P.ManageGuild] : [])])], channel: profile?.channel || null, incompleteScope } : null;
  return { row, probe };
}
function missingPermissions(required, actual) {
  if (typeof actual?.bitfield !== 'bigint' || actual.bitfield < 0n || typeof actual.has !== 'function') throw problem('STATE_INVALID');
  const needed = new Set(required);
  return PERMISSION_LABELS.filter(([bit]) => {
    if (!needed.has(bit)) return false;
    const granted = actual.has(bit);
    if (typeof granted !== 'boolean') throw problem('STATE_INVALID');
    return !granted;
  }).map(([, label]) => label);
}
function permissionPlan(context, probes) {
  const guild = [...new Set(probes.flatMap(probe => probe.guild))];
  const channels = new Map();
  for (const probe of probes) {
    if (!probe.channel) continue;
    const [key, label] = probe.channel;
    const id = context.layout?.channelIds?.[key];
    const boundId = snowflake(id) ? id : null;
    const mapKey = boundId || 'unbound:' + key;
    const saved = channels.get(mapKey);
    if (saved) { if (!saved.labels.includes(label)) saved.labels.push(label); }
    else channels.set(mapKey, { id: boundId, labels: [label] });
  }
  return { features: probes.map(probe => probe.feature), guild, channels: [...channels.values()],
    incompleteScope: probes.some(probe => probe.incompleteScope) };
}
function unavailablePermissions(plan, timestamp) {
  return { state: 'unavailable', features: plan.features, incompleteScope: plan.incompleteScope,
    checkedAt: new Date(timestamp).toISOString(), cached: false,
    guild: { state: plan.guild.length ? 'unavailable' : 'not_needed', missing: [] },
    channels: plan.channels.map(channel => ({ label: channel.labels.join(' / '), state: 'unavailable', missing: [] })) };
}
async function checkPermissions(client, context, plan, options) {
  const timestamp = now(options);
  const fallback = () => unavailablePermissions(plan, timestamp);
  const timeoutMs = options.permissionTimeoutMs ?? PERMISSION_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > PERMISSION_TIMEOUT_MS) throw problem('STATE_INVALID');
  let expired = false;
  let timer;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => { expired = true; resolve(fallback()); }, timeoutMs);
    timer.unref?.();
  });
  const work = (async () => {
    const { guild } = context;
    // Both definitions and member membership must be fresh. No member-list
    // request or privileged intent is required for the bot's own member.
    const roles = await guild.roles.fetch();
    if (expired) return fallback();
    if (!roles || typeof roles.values !== 'function' || typeof roles.has !== 'function' ||
        !roles.has(guild.id) || !Number.isSafeInteger(roles.size) || roles.size < 1 || roles.size > 1000) return fallback();
    for (const role of roles.values()) {
      if (!snowflake(role?.id) || role.guild?.id !== guild.id || typeof role.permissions?.bitfield !== 'bigint' || role.permissions.bitfield < 0n) return fallback();
    }
    const me = await guild.members.fetchMe({ force: true });
    if (expired) return fallback();
    if (!snowflake(client.user?.id) || me?.id !== client.user.id || me.guild?.id !== guild.id) return fallback();
    const guildResult = { state: plan.guild.length ? 'verified' : 'not_needed',
      missing: plan.guild.length ? missingPermissions(plan.guild, me.permissions) : [] };
    const channels = await Promise.all(plan.channels.map(async source => {
      const row = { label: source.labels.join(' / '), state: 'unavailable', missing: [] };
      if (!source.id || expired) return row;
      try {
        const channel = await guild.channels.fetch(source.id, { force: true });
        if (expired || !channel || channel.id !== source.id || channel.guildId !== guild.id ||
            ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type) ||
            channel.permissionsFor(guild.roles.everyone)?.has(P.ViewChannel) !== true) return row;
        row.missing = missingPermissions(PUBLIC_PERMISSIONS, channel.permissionsFor(me));
        row.state = 'verified';
      } catch { /* A missing/inaccessible source is not proof of missing permissions. */ }
      return row;
    }));
    return { state: plan.incompleteScope || channels.some(channel => channel.state !== 'verified') ? 'partial' : 'complete',
      features: plan.features, incompleteScope: plan.incompleteScope,
      checkedAt: new Date(timestamp).toISOString(), cached: false, guild: guildResult, channels };
  })().catch(fallback);
  try { return await Promise.race([work, deadline]); }
  finally { clearTimeout(timer); }
}
async function readPermissionChecks(client, dir, context, probes, options) {
  const plan = permissionPlan(context, probes);
  if (!probes.length) return { state: 'not_needed', features: [], checkedAt: null, cached: false,
    guild: { state: 'not_needed', missing: [] }, channels: [] };
  const signature = JSON.stringify({ guildId: context.guild.id, botId: client.user?.id,
    features: plan.features, guild: plan.guild.map(String), channels: plan.channels, incompleteScope: plan.incompleteScope });
  return lock(dir + ':server-health-permissions', async () => {
    const timestamp = now(options);
    const cached = permissionCache.get(context.guild);
    if (cached?.signature === signature && timestamp >= cached.timestamp && timestamp - cached.timestamp < PERMISSION_CACHE_MS) {
      return { ...JSON.parse(JSON.stringify(cached.result)), cached: true };
    }
    const result = await checkPermissions(client, context, plan, options);
    permissionCache.set(context.guild, { signature, timestamp, result });
    return JSON.parse(JSON.stringify(result));
  });
}
async function readHealthSnapshot(client, dir, context, options = {}) {
  const timestamp = now(options);
  const projections = await Promise.all(STATUS_FILES.map(([filename, label]) => statusProjection(dir, filename, label, context.guild.id, timestamp)));
  const features = projections.map(projection => projection.row);
  if (['LAYOUT_PENDING', 'STATE_INVALID'].includes(context.layoutIssue)) {
    // A previous successful setup report must not conceal a current root-state
    // failure. Do not copy any contents of the invalid file into this view.
    features[0] = { label: 'Channel layout', phase: 'attention', checkedAt: new Date(timestamp).toISOString(),
      help: context.layoutIssue === 'LAYOUT_PENDING'
        ? 'The saved channel setup is missing. Restore the existing setup file; no new setup was created.'
        : 'The saved channel setup is invalid. Review or restore the existing file; it has not been reset.' };
  }
  let runner = null;
  try {
    const raw = await readJson(path.join(dir, 'runner-status.json'), MAX_STATUS_BYTES);
    // A prior launcher process must not supply a misleading release number.
    // IDs are used only for binding; they never enter the returned projection.
    if (raw?.schema === 1 && raw.botPid === process.pid && raw.pid === process.ppid &&
        (raw.version === null || releaseVersion(raw.version)) &&
        (raw.targetVersion === undefined || raw.targetVersion === null || releaseVersion(raw.targetVersion)) &&
        RUNNER_STATES.has(raw.state) && isoDate(raw.updatedAt)) {
      // launch() publishes the new child's PID before activate() commits its
      // release. During that interval version still names the previous child.
      const version = raw.targetVersion != null && raw.targetVersion !== raw.version ? null : raw.version;
      runner = { version, state: raw.state, updatedAt: isoDate(raw.updatedAt) };
    }
  } catch { /* Missing/unreadable optional launcher metadata stays unavailable. */ }
  const rawPing = client.ws?.ping;
  const rawUptime = client.uptime;
  const permissions = options.includePermissions === true
    ? await readPermissionChecks(client, dir, context, projections.map(projection => projection.probe).filter(Boolean), options) : null;
  const setup = options.includeSetup === true ? await readSetupChecks(client, dir, context, options) : null;
  return { connected: isGatewayReady(client),
    ping: Number.isFinite(rawPing) && rawPing >= 0 && rawPing <= 600000 ? rawPing : null,
    uptime: Number.isSafeInteger(rawUptime) && rawUptime >= 0 ? rawUptime : null,
    buildVersion: readReleaseVersion(), runner, features, ...(permissions ? { permissions } : {}),
    ...(setup ? { setup } : {}), checkedAt: new Date(now(options)).toISOString() };
}
async function readSetupChecks(client, dir, context, options) {
  const timeoutMs = options.setupTimeoutMs ?? SETUP_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > SETUP_TIMEOUT_MS) throw problem('STATE_INVALID');
  const signature = JSON.stringify({ dir, guildId: context.guild.id, botId: context.botId });
  return lock(dir + ':server-health-setup', async () => {
    const timestamp = now(options);
    const cached = setupCache.get(context.guild);
    if (cached?.signature === signature && timestamp >= cached.timestamp && timestamp - cached.timestamp < PERMISSION_CACHE_MS) {
      return { ...JSON.parse(JSON.stringify(cached.result)), cached: true };
    }
    const result = await inspectSetup(client, dir, context, { now: options.now, timeoutMs });
    setupCache.set(context.guild, { signature, timestamp, result });
    return { ...JSON.parse(JSON.stringify(result)), cached: false };
  });
}
function validateView(view, interaction, context, id, options) {
  if (!object(view) || view.schema !== 1 || view.nonce !== id || !nonce(id) ||
      view.userId !== interaction.user.id || view.guildId !== context.guild.id || view.botId !== context.botId ||
      view.guildId !== interaction.guildId || view.channelId !== interaction.channelId ||
      !snowflake(view.messageId) || view.messageId !== interaction.message?.id ||
      !Number.isSafeInteger(view.expiresAt) || !snowflake(view.lastInteractionId) ||
      !isHealthMessage(interaction.message, context.botId, id) ||
      !(Number(interaction.message.flags?.bitfield ?? interaction.message.flags ?? 0) & MessageFlags.Ephemeral)) throw problem('VIEW_INVALID');
  if (view.page !== undefined && !['overview', 'permissions', 'setup'].includes(view.page)) throw problem('VIEW_INVALID');
  if (view.expiresAt <= now(options)) throw problem('VIEW_EXPIRED');
  return view;
}
async function showDashboard(dir, interaction, options, acknowledgement, id = null, page = null) {
  return lock(dir + ':server-health-view:' + interaction.user.id, async () => {
    const ack = await acknowledgement;
    if (!ack.ok) throw ack.error;
    const context = await dashboardContext(interaction.client, dir);
    if (interaction.guildId !== context.guild.id) throw problem('GUILD_BINDING_CONFLICT');
    if (!administrator(interaction, context.guild)) throw problem('ACTION_FORBIDDEN');
    let view;
    if (id) {
      view = validateView(await readJson(viewPath(dir, interaction.user.id), 8192), interaction, context, id, options);
      if (BigInt(interaction.id) <= BigInt(view.lastInteractionId)) throw problem('VIEW_INVALID');
      view.lastInteractionId = interaction.id;
      view.page = page || view.page || 'overview';
      // Same view/message binding; a successful refresh renews the short window.
      view.expiresAt = now(options) + VIEW_TTL;
    } else {
      if (interaction.commandId !== context.state.commandId) throw problem('COMMAND_NAME_CONFLICT');
      view = { schema: 1, nonce: crypto.randomBytes(12).toString('hex'), userId: interaction.user.id,
        guildId: context.guild.id, botId: context.botId, channelId: interaction.channelId, messageId: null,
        lastInteractionId: interaction.id, expiresAt: now(options) + VIEW_TTL, page: 'overview' };
    }
    // Setup inspection is explicit and can enumerate server resources. Check
    // current caller authority before starting it and again before its result.
    if (view.page === 'setup') await assertCurrentAdministrator(context.guild, interaction.user.id);
    const [snapshot, emojiIds] = await Promise.all([
      readHealthSnapshot(interaction.client, dir, context, { ...options, includePermissions: view.page === 'permissions',
        includeSetup: view.page === 'setup' }), readEmojiIds(dir, context.guild),
    ]);
    // A permission probe or queued refresh can outlive the interaction's old
    // administrator snapshot. Validate current authority immediately before
    // saving the private view and releasing the allowlisted status projection.
    // Diagnostic caching never caches the caller's authority.
    await assertCurrentAdministrator(context.guild, interaction.user.id);
    await writeJson(viewPath(dir, interaction.user.id), view);
    const payload = buildHealthDashboard({ snapshot, nonce: view.nonce, emojiIds, page: view.page });
    const reply = await interaction.editReply(payload);
    if (!isOwnedInteractionReply(reply, context.botId, viewMessageIds(view.nonce, view.page)) ||
        !(Number(reply.flags?.bitfield ?? reply.flags ?? 0) & MessageFlags.Ephemeral) ||
        (view.messageId && reply.id !== view.messageId)) throw problem('VIEW_INVALID');
    view.messageId = reply.id;
    await writeJson(viewPath(dir, interaction.user.id), view);
  });
}
async function handleServerHealthInteraction(interaction, options = {}) {
  const command = interaction?.isChatInputCommand?.() && interaction.commandName === COMMAND.name;
  const action = interaction?.isButton?.() && typeof interaction.customId === 'string'
    ? [[PREFIX, null], [PERMISSIONS_PREFIX, 'permissions'], [OVERVIEW_PREFIX, 'overview'], [SETUP_PREFIX, 'setup']].find(([prefix]) =>
      interaction.customId.startsWith(prefix) && nonce(interaction.customId.slice(prefix.length))) : null;
  const refresh = !!action;
  if ((!command && !refresh) || ![interaction.id, interaction.guildId, interaction.channelId, interaction.user?.id].every(snowflake) ||
      interaction.deferred || interaction.replied) return false;
  const id = refresh ? interaction.customId.slice(action[0].length) : null;
  if (refresh && (!isHealthMessage(interaction.message, interaction.client.user.id, id) ||
      !componentIds(interaction.message).includes(interaction.customId) ||
      !(Number(interaction.message.flags?.bitfield ?? interaction.message.flags ?? 0) & MessageFlags.Ephemeral))) return false;
  let acknowledgementStarted = false;
  let acknowledgementConfirmed = false;
  try {
    acknowledgementStarted = true;
    const acknowledgement = (refresh ? interaction.deferUpdate() : interaction.deferReply({ flags: MessageFlags.Ephemeral }))
      .then(() => { acknowledgementConfirmed = true; return { ok: true }; }, error => ({ ok: false, error }));
    // Fail an unauthorized request before opening any status/control file.
    if (!administrator(interaction, interaction.guild) || interaction.user.bot) {
      const ack = await acknowledgement;
      if (!ack.ok) throw ack.error;
      throw problem('ACTION_FORBIDDEN');
    }
    await showDashboard(dataDirectory(options), interaction, options, acknowledgement, id, action?.[1] || null);
  } catch (error) {
    if (acknowledgementStarted && !acknowledgementConfirmed) return true;
    const code = safeCode(error, EXTRA_CODES);
    const text = ['ACTION_FORBIDDEN', 'ADMIN_REQUIRED'].includes(code) ? 'Only server administrators can view this dashboard.'
      : code === 'ADMIN_STATE_UNCERTAIN' ? 'Your current administrator access could not be verified. Run /server-status again shortly.'
      : ['VIEW_INVALID', 'VIEW_EXPIRED'].includes(code) ? 'This private view is expired or has been replaced. Run /server-status for a new dashboard.'
      : 'The dashboard could not be loaded. Run /server-status again shortly; no server settings were changed.';
    const payload = buildHealthNotice(text);
    if (refresh) {
      payload.flags |= MessageFlags.Ephemeral;
      await interaction.followUp(payload).catch(() => {});
    } else if (interaction.deferred) await interaction.editReply(payload).catch(() => {});
    else { payload.flags |= MessageFlags.Ephemeral; await interaction.reply(payload).catch(() => {}); }
  }
  return true;
}

module.exports = { provisionServerHealth, handleServerHealthInteraction, readHealthSnapshot, COMMAND, STATUS_FILES };

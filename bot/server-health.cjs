'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const { ApplicationCommandManager, ApplicationCommandType, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const { dataDirectory, readJson, writeJson, lock, problem, safeCode, snowflake, nonce, object, now, loadLayout, isOwnedMessage } = require('./community-core.cjs');
const { readEmojiIds } = require('./community-theme.cjs');
const { HEALTH_VERSION: VERSION, HEALTH_PREFIX: PREFIX, buildHealthDashboard, buildHealthNotice } = require('./server-health-content.cjs');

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
const VIEW_TTL = 15 * 60_000;
const EXTRA_CODES = ['COMMAND_NAME_CONFLICT', 'SAVED_COMMAND_UNAVAILABLE', 'COMMAND_STATE_UNCERTAIN', 'BOT_BINDING_CONFLICT',
  'ACTION_FORBIDDEN', 'VIEW_INVALID', 'VIEW_EXPIRED'];
const RUNNER_STATES = new Set(['online', 'offline', 'starting', 'preparing', 'recovering', 'restarting', 'stopping', 'stopped', 'error']);
const HELP = Object.freeze({
  MISSING_PERMISSIONS: 'Check the bot’s permissions in the affected channel.',
  DISCORD_PERMISSION_DENIED: 'Check the bot’s server and channel permissions.',
  ROLE_HIERARCHY: 'Move the bot’s role above the roles it must assign.',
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
  ROLE_CREATE_UNCERTAIN: 'Checking an uncertain role creation; no duplicate is created.',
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
  CODE_DUPLICATE: 'This game code already exists; choose a different code.',
  CODE_LIMIT: 'The active code limit has been reached; close an existing code before adding another.',
  CODE_CAPACITY: 'Code storage is full; existing entries are preserved.',
  CODE_CLOSED: 'This code has already expired or been closed.',
});

function statePath(dir) { return path.join(dir, 'server-health.json'); }
function viewPath(dir, userId) {
  if (!snowflake(userId)) throw problem('VIEW_INVALID');
  return path.join(dir, 'server-health', 'views', userId + '.json');
}
function isoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && parsed >= 0 ? new Date(parsed).toISOString() : null;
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
async function statusProjection(dir, filename, label, guildId) {
  let raw;
  try { raw = await readJson(path.join(dir, filename), MAX_STATUS_BYTES); }
  catch { return { label, phase: 'unavailable', checkedAt: null, help: 'The last status report could not be read.' }; }
  if (!raw) return { label, phase: 'waiting', checkedAt: null, help: 'Waiting for the first feature check.' };
  if ((raw.guildId !== undefined && raw.guildId !== null && raw.guildId !== guildId) ||
      !['complete', 'pending'].includes(raw.status) || !isoDate(raw.updatedAt)) {
    return { label, phase: 'unavailable', checkedAt: null, help: 'The status report is invalid or belongs to another server.' };
  }
  const checkedAt = isoDate(raw.updatedAt);
  const phase = raw.status === 'complete' && !raw.code ? 'ready' : 'attention';
  const row = { label, phase, checkedAt, help: phase === 'ready' ? '' : helpFor(raw.code) || 'The feature is waiting and will retry automatically.' };
  if (filename === 'game-stats-status.json' && raw.connected === false) {
    row.phase = 'disconnected'; row.help = 'Use Connect Game in the Updates channel.';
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
  return row;
}
async function readHealthSnapshot(client, dir, context, options = {}) {
  const features = await Promise.all(STATUS_FILES.map(([filename, label]) => statusProjection(dir, filename, label, context.guild.id)));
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
  return { connected: client.isReady?.() === true,
    ping: Number.isFinite(rawPing) && rawPing >= 0 && rawPing <= 600000 ? rawPing : null,
    uptime: Number.isSafeInteger(rawUptime) && rawUptime >= 0 ? rawUptime : null,
    runner, features, checkedAt: new Date(now(options)).toISOString() };
}
function validateView(view, interaction, context, id, options) {
  if (!object(view) || view.schema !== 1 || view.nonce !== id || !nonce(id) ||
      view.userId !== interaction.user.id || view.guildId !== context.guild.id || view.botId !== context.botId ||
      view.guildId !== interaction.guildId || view.channelId !== interaction.channelId ||
      !snowflake(view.messageId) || view.messageId !== interaction.message?.id ||
      !Number.isSafeInteger(view.expiresAt) || !snowflake(view.lastInteractionId) ||
      !isOwnedMessage(interaction.message, context.botId, [PREFIX + id]) ||
      !(Number(interaction.message.flags?.bitfield ?? interaction.message.flags ?? 0) & MessageFlags.Ephemeral)) throw problem('VIEW_INVALID');
  if (view.expiresAt <= now(options)) throw problem('VIEW_EXPIRED');
  return view;
}
async function showDashboard(dir, interaction, options, acknowledgement, id = null) {
  return lock(dir + ':server-health-view:' + interaction.user.id, async () => {
    const ack = await acknowledgement;
    if (!ack.ok) throw ack.error;
    const context = await bound(interaction.client, dir);
    if (interaction.guildId !== context.guild.id) throw problem('GUILD_BINDING_CONFLICT');
    if (!administrator(interaction, context.guild)) throw problem('ACTION_FORBIDDEN');
    let view;
    if (id) {
      view = validateView(await readJson(viewPath(dir, interaction.user.id), 8192), interaction, context, id, options);
      if (BigInt(interaction.id) <= BigInt(view.lastInteractionId)) throw problem('VIEW_INVALID');
      view.lastInteractionId = interaction.id;
      // Same view/message binding; a successful refresh renews the short window.
      view.expiresAt = now(options) + VIEW_TTL;
    } else {
      if (interaction.commandId !== context.state.commandId) throw problem('COMMAND_NAME_CONFLICT');
      view = { schema: 1, nonce: crypto.randomBytes(12).toString('hex'), userId: interaction.user.id,
        guildId: context.guild.id, botId: context.botId, channelId: interaction.channelId, messageId: null,
        lastInteractionId: interaction.id, expiresAt: now(options) + VIEW_TTL };
    }
    await writeJson(viewPath(dir, interaction.user.id), view);
    const [snapshot, emojiIds] = await Promise.all([
      readHealthSnapshot(interaction.client, dir, context, options), readEmojiIds(dir, context.guild),
    ]);
    const payload = buildHealthDashboard({ snapshot, nonce: view.nonce, emojiIds });
    const reply = await interaction.editReply(payload);
    if (!isOwnedMessage(reply, context.botId, [PREFIX + view.nonce]) ||
        !(Number(reply.flags?.bitfield ?? reply.flags ?? 0) & MessageFlags.Ephemeral) ||
        (view.messageId && reply.id !== view.messageId)) throw problem('VIEW_INVALID');
    view.messageId = reply.id;
    await writeJson(viewPath(dir, interaction.user.id), view);
  });
}
async function handleServerHealthInteraction(interaction, options = {}) {
  const command = interaction?.isChatInputCommand?.() && interaction.commandName === COMMAND.name;
  const refresh = interaction?.isButton?.() && typeof interaction.customId === 'string' && interaction.customId.startsWith(PREFIX)
    && nonce(interaction.customId.slice(PREFIX.length));
  if ((!command && !refresh) || ![interaction.id, interaction.guildId, interaction.channelId, interaction.user?.id].every(snowflake) ||
      interaction.deferred || interaction.replied) return false;
  const id = refresh ? interaction.customId.slice(PREFIX.length) : null;
  if (refresh && (!isOwnedMessage(interaction.message, interaction.client.user.id, [PREFIX + id]) ||
      !(Number(interaction.message.flags?.bitfield ?? interaction.message.flags ?? 0) & MessageFlags.Ephemeral))) return false;
  try {
    const acknowledgement = (refresh ? interaction.deferUpdate() : interaction.deferReply({ flags: MessageFlags.Ephemeral }))
      .then(() => ({ ok: true }), error => ({ ok: false, error }));
    // Fail an unauthorized request before opening any status/control file.
    if (!administrator(interaction, interaction.guild) || interaction.user.bot) {
      const ack = await acknowledgement;
      if (!ack.ok) throw ack.error;
      throw problem('ACTION_FORBIDDEN');
    }
    await showDashboard(dataDirectory(options), interaction, options, acknowledgement, id);
  } catch (error) {
    const code = safeCode(error, EXTRA_CODES);
    const text = code === 'ACTION_FORBIDDEN' ? 'Only server administrators can view this dashboard.'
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

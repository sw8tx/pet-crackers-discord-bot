'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { getConfiguredGame } = require('./game-stats.cjs');
const { ChannelType, PermissionFlagsBits: P, MessageFlags, MessageFlagsBitField } = require('discord.js');
const {
  PANEL_VERSION, CUSTOM_ID_PREFIX, TOPICS, buildWelcomePanel, buildInfoReply,
} = require('./panel-content.cjs');

const SAFE_CODES = new Set([
  'STATE_INVALID', 'STATE_WRITE_FAILED', 'LAYOUT_PENDING', 'GUILD_BINDING_CONFLICT',
  'SAVED_GUILD_UNAVAILABLE', 'SAVED_CHANNEL_UNAVAILABLE', 'CHANNEL_TYPE_CONFLICT',
  'PRIVATE_CHANNEL_CONFLICT', 'MISSING_PERMISSIONS', 'PANEL_MESSAGE_UNAVAILABLE',
  'PANEL_MESSAGE_CONFLICT', 'AMBIGUOUS_EXISTING_PANEL', 'HISTORY_UNCERTAIN',
  'DISCORD_PERMISSION_DENIED', 'PANEL_RETRY_PENDING',
]);
const EXPECTED_BUTTONS = new Set(TOPICS.map(topic => CUSTOM_ID_PREFIX + topic));
// The user explicitly requested this redesigned panel to be posted again. This
// allowance is fixed to that request; later revisions must not opt in implicitly.
const REPOST_REVISION = 'pet-crackers-panel-3';
// Keep the previous request's marker readable when applying this new explicit
// delivery request. Only the current fixed revision grants a new restoration.
const ACCEPTED_REPOST_REVISIONS = new Set(['pet-crackers-panel-2', REPOST_REVISION]);

function problem(code) { return Object.assign(new Error(code), { code }); }
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function isSnowflake(value) { return typeof value === 'string' && /^[0-9]{16,22}$/.test(value); }
function defaultDataDir() {
  return process.env.PET_CRACKERS_DATA_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'PetCrackersBot');
}
function validIdMap(value) {
  return isObject(value) && Object.entries(value).every(([key, id]) => /^[a-z][a-z-]{0,40}$/.test(key) && isSnowflake(id));
}

async function readJson(filename) {
  try {
    const stat = await fs.stat(filename);
    if (!stat.isFile() || stat.size > 32768) throw problem('STATE_INVALID');
    const bytes = await fs.readFile(filename, 'utf8');
    if (Buffer.byteLength(bytes) > 32768) throw problem('STATE_INVALID');
    const value = JSON.parse(bytes);
    if (!isObject(value)) throw problem('STATE_INVALID');
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw problem('STATE_INVALID');
  }
}

async function writeJson(filename, value) {
  await fs.mkdir(path.dirname(filename), { recursive: true });
  const temporary = filename + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  try {
    await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try { await fs.rename(temporary, filename); break; }
      catch (error) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= 4) throw error;
        await new Promise(resolve => setTimeout(resolve, 25 * 2 ** attempt));
      }
    }
  } finally { await fs.unlink(temporary).catch(() => {}); }
}

function validateLayout(layout) {
  if (!layout) throw problem('LAYOUT_PENDING');
  if (layout.schema !== 1 || !isSnowflake(layout.guildId) || !validIdMap(layout.channelIds) ||
      !validIdMap(layout.categoryIds) ||
      (layout.completedVersion !== null && typeof layout.completedVersion !== 'string')) throw problem('STATE_INVALID');
  // An unrelated channel collision must not prevent delivery to the already
  // saved rules channel. Its current type, visibility and permissions are checked
  // independently below; an absent binding is never guessed from a channel name.
  if (!isSnowflake(layout.channelIds.rules)) throw problem('LAYOUT_PENDING');
  return layout;
}

function validateState(state) {
  if (!isObject(state) || state.schema !== 1 || !isSnowflake(state.guildId) || !isSnowflake(state.channelId) ||
      (state.messageId !== null && !isSnowflake(state.messageId)) ||
      typeof state.nonce !== 'string' || !/^[a-f0-9]{24}$/.test(state.nonce) ||
      typeof state.sendAttempted !== 'boolean' ||
      (state.version !== null && (typeof state.version !== 'string' || !/^[a-z0-9-]{1,80}$/.test(state.version))) ||
      (state.renderHash !== null && (typeof state.renderHash !== 'string' || !/^[a-f0-9]{64}$/.test(state.renderHash))) ||
      (state.repostRevision !== undefined && state.repostRevision !== null && !ACCEPTED_REPOST_REVISIONS.has(state.repostRevision)) ||
      (state.messageId === null && (state.version !== null || state.renderHash !== null))) throw problem('STATE_INVALID');
  return state;
}

function assertBinding(state, layout) {
  if (state && (state.guildId !== layout.guildId || state.channelId !== layout.channelIds.rules)) {
    throw problem('GUILD_BINDING_CONFLICT');
  }
}

function componentIds(components) {
  const ids = [];
  function walk(value, depth = 0) {
    if (!value || depth > 8) return;
    if (typeof value.toJSON === 'function') value = value.toJSON();
    const id = value.custom_id ?? value.customId;
    if (typeof id === 'string') ids.push(id);
    if (Array.isArray(value.components)) for (const child of value.components) walk(child, depth + 1);
    if (value.accessory) walk(value.accessory, depth + 1);
  }
  for (const component of components || []) walk(component);
  return ids;
}

function isOwnedPanel(message, botId) {
  if (!isSnowflake(botId) || !message || !isSnowflake(message.id) || message.author?.id !== botId || message.webhookId || message.webhook_id) return false;
  try {
    const ids = componentIds(message.components);
    return ids.length === EXPECTED_BUTTONS.size && new Set(ids).size === EXPECTED_BUTTONS.size &&
      ids.every(id => EXPECTED_BUTTONS.has(id));
  } catch { return false; }
}

async function readEmojiIds(dataDir, guild) {
  // The icon pack is optional. A missing, incomplete or invalid icon state never blocks this panel.
  try {
    const state = await readJson(path.join(dataDir, 'emoji-import.json'));
    if (!state || state.schema !== 1 || state.guildId !== guild.id || !isObject(state.items)) return {};
    const result = {};
    for (const [name, item] of Object.entries(state.items)) {
      if (!/^pc_[a-z0-9_]{1,29}$/.test(name) || !isObject(item) || !isSnowflake(item.id)) continue;
      const current = guild.emojis?.cache?.get(item.id);
      if (!current || current.available === false || current.animated || current.managed || current.name !== name) continue;
      result[name] = item.id;
    }
    return result;
  } catch { return {}; }
}

async function findExistingPanel(channel, botId) {
  const matches = new Map();
  const seen = new Set();
  let before;
  // A rules channel normally has only a few messages. Never infer absence from an incomplete scan.
  for (let page = 0; page < 10; page++) {
    const options = { limit: 100, cache: false };
    if (before) options.before = before;
    const batch = await channel.messages.fetch(options);
    if (!batch || typeof batch.values !== 'function') throw problem('HISTORY_UNCERTAIN');
    const messages = [...batch.values()];
    if (messages.some(message => !isSnowflake(message.id) || seen.has(message.id))) throw problem('HISTORY_UNCERTAIN');
    for (const message of messages) {
      seen.add(message.id);
      if (isOwnedPanel(message, botId)) matches.set(message.id, message);
    }
    if (matches.size > 1) throw problem('AMBIGUOUS_EXISTING_PANEL');
    if (messages.length < 100) return matches.values().next().value || null;
    const oldest = messages.reduce((id, message) => BigInt(message.id) < BigInt(id) ? message.id : id, messages[0].id);
    if (before && BigInt(oldest) >= BigInt(before)) throw problem('HISTORY_UNCERTAIN');
    before = oldest;
  }
  throw problem('HISTORY_UNCERTAIN');
}

function safeErrorCode(error) {
  if (SAFE_CODES.has(error?.code)) return error.code;
  if (error?.status === 403 || [50001, 50013].includes(Number(error?.code))) return 'DISCORD_PERMISSION_DENIED';
  return 'PANEL_RETRY_PENDING';
}

async function provisionCommunityPanel(client, options = {}) {
  const result = { status: 'pending', version: PANEL_VERSION, guildId: null, channelId: null, messageId: null, created: false, updated: false };
  let statusFilename;
  try {
    const dataDir = path.resolve(options.dataDir || defaultDataDir());
    const filename = path.join(dataDir, 'community-panel.json');
    statusFilename = path.join(dataDir, 'community-panel-status.json');
    const [saved, layoutData] = await Promise.all([
      readJson(filename), readJson(path.join(dataDir, 'server-layout.json')),
    ]);
    let state = saved === null ? null : validateState(saved);
    const layout = validateLayout(layoutData);
    assertBinding(state, layout);
    result.guildId = layout.guildId;
    result.channelId = layout.channelIds.rules;
    result.messageId = state?.messageId || null;
    const guild = client.guilds.cache.get(layout.guildId);
    if (!guild || guild.available === false) throw problem('SAVED_GUILD_UNAVAILABLE');
    if (!isSnowflake(client.user?.id)) throw problem('STATE_INVALID');
    let channel;
    try { channel = await guild.channels.fetch(result.channelId, { force: true }); }
    catch (error) { throw Number(error?.code) === 10003 ? problem('SAVED_CHANNEL_UNAVAILABLE') : error; }
    if (!channel || channel.guildId !== guild.id) throw problem('SAVED_CHANNEL_UNAVAILABLE');
    if (![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) throw problem('CHANNEL_TYPE_CONFLICT');
    const flags = BigInt(channel.flags?.bitfield || 0);
    if (channel.viewable === false || (flags & (1n << 17n)) || !channel.permissionsFor(guild.roles.everyone)?.has(P.ViewChannel)) {
      throw problem('PRIVATE_CHANNEL_CONFLICT');
    }
    const me = guild.members.me || await guild.members.fetchMe();
    const permissions = me && channel.permissionsFor(me);
    if (![P.ViewChannel, P.SendMessages, P.ReadMessageHistory].every(bit => permissions?.has(bit))) throw problem('MISSING_PERMISSIONS');
    const save = async () => {
      state.updatedAt = new Date().toISOString();
      try { await writeJson(filename, state); }
      catch { throw problem('STATE_WRITE_FAILED'); }
    };
    if (!state) {
      state = {
        schema: 1, guildId: guild.id, channelId: channel.id, messageId: null,
        nonce: crypto.randomBytes(12).toString('hex'), sendAttempted: false, version: null, renderHash: null,
        repostRevision: PANEL_VERSION === REPOST_REVISION ? REPOST_REVISION : null,
      };
      // Persist the target and deduplication nonce before the first send.
      await save();
    }
    let message;
    if (state.messageId) {
      try { message = await channel.messages.fetch({ message: state.messageId, force: true, cache: false }); }
      catch (error) {
        // Only Discord's definitive Unknown Message response proves deletion.
        // Permissions, network failures and empty responses are never a reason
        // to discard the saved ID or create another message.
        if (Number(error?.code) !== 10008 || (error.status !== undefined && error.status !== 404)) throw error;
        const mayRepost = PANEL_VERSION === REPOST_REVISION && state.version !== REPOST_REVISION &&
          state.repostRevision !== REPOST_REVISION;
        if (!mayRepost) throw problem('PANEL_MESSAGE_UNAVAILABLE');
        // Recover an already posted owned panel before consuming the one-time
        // request. An incomplete history read leaves the existing state intact.
        message = await findExistingPanel(channel, client.user.id);
        state.repostRevision = REPOST_REVISION;
        state.messageId = message?.id || null;
        state.version = null;
        state.renderHash = null;
        if (!message) {
          state.nonce = crypto.randomBytes(12).toString('hex');
          state.sendAttempted = false;
        }
        result.messageId = state.messageId;
        // Persist the consumed request and a fresh nonce before any new send.
        // A lost response resumes through the normal null-ID history recovery.
        await save();
      }
      if (!message && state.messageId) throw problem('PANEL_MESSAGE_UNAVAILABLE');
      if (message && !isOwnedPanel(message, client.user.id)) throw problem('PANEL_MESSAGE_CONFLICT');
    } else {
      message = await findExistingPanel(channel, client.user.id);
      if (message) {
        state.messageId = message.id;
        result.messageId = message.id;
        await save();
      }
    }

    if (PANEL_VERSION === REPOST_REVISION && state.repostRevision !== REPOST_REVISION) {
      // Reusing/upgrading a still-present panel also fulfills this request. A
      // later manual deletion must not lead to an endless recreation cycle.
      state.repostRevision = REPOST_REVISION;
      await save();
    }

    const emojiIds = await readEmojiIds(dataDir, guild);
    const game = await getConfiguredGame(client, { dataDir });
    const payload = buildWelcomePanel({ channels: layout.channelIds, emojiIds, gameUrl: game?.url });
    const renderHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    if (!message) {
      state.sendAttempted = true;
      await save();
      message = await channel.send({ ...payload, nonce: state.nonce, enforceNonce: true });
      if (!isOwnedPanel(message, client.user.id)) throw problem('PANEL_RETRY_PENDING');
      state.messageId = message.id;
      result.messageId = message.id;
      result.created = true;
      // Persist the ID first, so even a failed later status write cannot cause another send.
      await save();
    } else if (state.renderHash !== renderHash || state.version !== PANEL_VERSION) {
      message = await message.edit(payload);
      if (!isOwnedPanel(message, client.user.id) || message.id !== state.messageId) throw problem('PANEL_MESSAGE_CONFLICT');
      result.updated = true;
    }
    state.version = PANEL_VERSION;
    state.renderHash = renderHash;
    await save();
    result.messageId = state.messageId;
    result.status = 'complete';
  } catch (error) {
    result.code = safeErrorCode(error);
  } finally {
    if (statusFilename) await writeJson(statusFilename, { ...result, updatedAt: new Date().toISOString() }).catch(() => {});
  }
  return result;
}

async function handlePanelInteraction(interaction, options = {}) {
  if (!interaction?.isButton?.() || !EXPECTED_BUTTONS.has(interaction.customId) ||
      !isSnowflake(interaction.guildId) || !isSnowflake(interaction.channelId) ||
      !isOwnedPanel(interaction.message, interaction.client?.user?.id) || interaction.deferred || interaction.replied) return false;
  const dataDir = path.resolve(options.dataDir || defaultDataDir());
  let state;
  let layout;
  try {
    // Tiny local binding reads precede acknowledgement; all other I/O is deferred until after it.
    const [saved, layoutData] = await Promise.all([
      readJson(path.join(dataDir, 'community-panel.json')), readJson(path.join(dataDir, 'server-layout.json')),
    ]);
    state = validateState(saved);
    layout = validateLayout(layoutData);
    assertBinding(state, layout);
    if (interaction.guildId !== state.guildId || interaction.channelId !== state.channelId ||
        (state.messageId && interaction.message.id !== state.messageId)) return false;
    if (!state.messageId && !state.sendAttempted) return false;
  } catch { return false; }
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  } catch { return true; }
  try {
    const guild = interaction.client.guilds.cache.get(state.guildId);
    const emojiIds = guild ? await readEmojiIds(dataDir, guild) : {};
    const topic = interaction.customId.slice(CUSTOM_ID_PREFIX.length);
    const game = await getConfiguredGame(interaction.client, { dataDir });
    const reply = { ...buildInfoReply(topic, { channels: layout.channelIds, emojiIds, gameUrl: game?.url }) };
    // Visibility is fixed by deferReply. Edit flags can add V2 but cannot change Ephemeral.
    if (reply.flags !== undefined) {
      const flags = new MessageFlagsBitField(reply.flags).bitfield & ~MessageFlags.Ephemeral;
      if (flags) reply.flags = flags;
      else delete reply.flags;
    }
    await interaction.editReply(reply);
  } catch {
    await interaction.editReply({ content: 'This information is temporarily unavailable. Please try again.', allowedMentions: { parse: [] } }).catch(() => {});
  }
  return true;
}

module.exports = { provisionCommunityPanel, handlePanelInteraction };

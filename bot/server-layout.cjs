'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { ChannelType, PermissionFlagsBits: P, OverwriteType } = require('discord.js');

const LAYOUT_VERSION = 'pet-crackers-layout-1';
const REASON = 'Requested Pet Crackers community channel layout';
const LAYOUT = [
  { key: 'start', name: 'Start Here', channels: [
    { key: 'welcome', name: '👋・welcome', type: ChannelType.GuildText, readOnly: true, topic: 'Welcome to Pet Crackers. Your starting point for the game and its community.' },
    { key: 'rules', name: '📜・rules', type: ChannelType.GuildText, readOnly: true, topic: 'Community rules and guidelines for the Pet Crackers server.' },
    { key: 'announcements', name: '📢・announcements', type: ChannelType.GuildText, readOnly: true, topic: 'Official Pet Crackers news and important announcements.' },
    { key: 'updates', name: '🛠️・updates', type: ChannelType.GuildText, readOnly: true, topic: 'Game updates, patch notes, fixes, and previews of what is next.' },
  ] },
  { key: 'game', name: 'Pet Crackers', channels: [
    { key: 'giveaways', name: '🎁・giveaways', type: ChannelType.GuildText, readOnly: true, topic: 'Official community giveaways, prizes, and entry details.' },
    { key: 'codes', name: '🎟️・codes', type: ChannelType.GuildText, readOnly: true, topic: 'Official Pet Crackers reward codes and redemption information.' },
    { key: 'suggestions', name: '💡・suggestions', type: ChannelType.GuildText, topic: 'Share ideas for pets, worlds, features, and improvements.' },
  ] },
  { key: 'community', name: 'Community', channels: [
    { key: 'general', name: '💬・general', type: ChannelType.GuildText, topic: 'Chat with the Pet Crackers community and share your progress.' },
    { key: 'media', name: '📸・media', type: ChannelType.GuildText, topic: 'Pet Crackers screenshots, clips, fan art, and your best moments.' },
    { key: 'hangout', name: '🔊・hangout', type: ChannelType.GuildVoice },
  ] },
  { key: 'support', name: 'Support', channels: [
    { key: 'bug-reports', name: '🐛・bug-reports', type: ChannelType.GuildText, topic: 'Report bugs with steps to reproduce the issue and a screenshot when possible.' },
    { key: 'support', name: '🎫・support', type: ChannelType.GuildText, topic: 'Ask the Pet Crackers team for help. This is a public support channel.' },
  ] },
];

const SAFE_CODES = new Set([
  'STATE_INVALID', 'STATE_WRITE_FAILED', 'GUILD_SELECTION_REQUIRED', 'SAVED_GUILD_UNAVAILABLE',
  'MISSING_PERMISSIONS', 'SAVED_CHANNEL_UNAVAILABLE', 'PRIVATE_CHANNEL_CONFLICT',
  'AMBIGUOUS_EXISTING_CHANNEL', 'CHANNEL_TYPE_CONFLICT', 'DISCORD_PERMISSION_DENIED',
]);
function problem(code) { return Object.assign(new Error(code), { code }); }
function defaultDataDir() {
  return process.env.PET_CRACKERS_DATA_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'PetCrackersBot');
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
function isSnowflake(value) { return typeof value === 'string' && /^[0-9]{16,22}$/.test(value); }
function validIdMap(value) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([key, id]) => /^[a-z][a-z-]{0,40}$/.test(key) && isSnowflake(id));
}
async function readState(filename) {
  let bytes;
  try {
    const stat = await fs.stat(filename);
    if (!stat.isFile() || stat.size > 32768) throw problem('STATE_INVALID');
    bytes = await fs.readFile(filename, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw problem('STATE_INVALID');
  }
  let state;
  try { state = JSON.parse(bytes); } catch { throw problem('STATE_INVALID'); }
  if (!state || state.schema !== 1 || !isSnowflake(state.guildId) ||
      !validIdMap(state.categoryIds) || !validIdMap(state.channelIds) ||
      (state.completedVersion !== null && typeof state.completedVersion !== 'string')) throw problem('STATE_INVALID');
  return state;
}
function slug(name) {
  return String(name || '').normalize('NFKC').trim().toLowerCase().replace(/^[^a-z0-9]+/, '');
}
function categoryName(name) { return String(name || '').trim().toLowerCase(); }
function acceptsType(actual, expected) { return Array.isArray(expected) ? expected.includes(actual) : actual === expected; }
function compatibleTypes(spec) {
  return spec.type === ChannelType.GuildText ? [ChannelType.GuildText, ChannelType.GuildAnnouncement] : spec.type;
}
function isPublic(channel, guild) {
  const flags = BigInt(channel.flags?.bitfield || 0);
  return channel.viewable !== false && !(flags & (1n << 17n)) &&
    Boolean(channel.permissionsFor(guild.roles.everyone)?.has(P.ViewChannel));
}
function ensureAccessible(channel, guild, expectedType) {
  if (!acceptsType(channel.type, expectedType)) throw problem('CHANNEL_TYPE_CONFLICT');
  if (!isPublic(channel, guild)) throw problem('PRIVATE_CHANNEL_CONFLICT');
  return channel;
}
function findExisting(all, savedId, matches, guild, expectedType) {
  if (savedId) {
    const channel = all.get(savedId);
    // Missing channels may be hidden, not deleted. Never recreate or open them blindly.
    if (!channel) throw problem('SAVED_CHANNEL_UNAVAILABLE');
    return ensureAccessible(channel, guild, expectedType);
  }
  const candidates = [...all.values()].filter(channel => acceptsType(channel.type, expectedType) && matches(channel));
  if (candidates.length > 1) throw problem('AMBIGUOUS_EXISTING_CHANNEL');
  return candidates.length ? ensureAccessible(candidates[0], guild, expectedType) : null;
}
function creationPermissions(guild, me, readOnly = false) {
  const deny = readOnly ? [P.SendMessages, P.CreatePublicThreads, P.CreatePrivateThreads, P.SendMessagesInThreads]
    .filter(bit => me.permissions.has(bit)) : [];
  return [
    { id: guild.id, type: OverwriteType.Role, allow: [P.ViewChannel, P.ReadMessageHistory], deny },
    { id: me.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.ReadMessageHistory, P.ManageChannels, P.SendMessages], deny: [] },
  ];
}

async function provisionServerLayout(client, options = {}) {
  const dataDir = path.resolve(options.dataDir || defaultDataDir());
  const filename = path.join(dataDir, 'server-layout.json');
  let state = null;
  const result = { status: 'pending', version: LAYOUT_VERSION, guildId: null, created: 0, reused: 0 };
  const save = async () => {
    state.updatedAt = new Date().toISOString();
    try { await writeJson(filename, state); }
    catch { throw problem('STATE_WRITE_FAILED'); }
  };
  try {
    state = await readState(filename);
    const guilds = [...client.guilds.cache.values()];
    let guild;
    if (state) {
      result.guildId = state.guildId;
      guild = client.guilds.cache.get(state.guildId);
      if (!guild || guild.available === false) throw problem('SAVED_GUILD_UNAVAILABLE');
    } else {
      if (guilds.length !== 1 || guilds[0].available === false) throw problem('GUILD_SELECTION_REQUIRED');
      guild = guilds[0];
      if (!isSnowflake(guild.id)) throw problem('STATE_INVALID');
      state = { schema: 1, guildId: guild.id, categoryIds: {}, channelIds: {}, completedVersion: null };
      result.guildId = guild.id;
      // Bind this installation to one guild before its first external mutation.
      await save();
    }
    if (state.completedVersion === LAYOUT_VERSION) {
      result.status = 'complete';
      result.alreadyComplete = true;
      return result;
    }

    const me = guild.members.me || await guild.members.fetchMe();
    if (!me || ![P.ManageChannels, P.ViewChannel, P.ReadMessageHistory, P.SendMessages].every(bit => me.permissions.has(bit))) {
      throw problem('MISSING_PERMISSIONS');
    }
    const all = await guild.channels.fetch();
    const existingCategories = new Map();
    const existingChannels = new Map();
    // Preflight every name collision before creating the first category.
    for (const category of LAYOUT) {
      const currentCategory = findExisting(all, state.categoryIds[category.key],
        channel => categoryName(channel.name) === categoryName(category.name), guild, ChannelType.GuildCategory);
      if (currentCategory && !currentCategory.permissionsFor(me)?.has(P.ManageChannels)) throw problem('MISSING_PERMISSIONS');
      existingCategories.set(category.key, currentCategory);
      for (const spec of category.channels) {
        const aliases = spec.key === 'announcements' ? ['announcements', 'announcement'] :
          spec.key === 'hangout' ? ['hangout', 'general'] : [spec.key];
        const currentChannel = findExisting(all, state.channelIds[spec.key],
          channel => aliases.includes(slug(channel.name)), guild, compatibleTypes(spec));
        if (currentChannel && !currentChannel.permissionsFor(me)?.has(P.ManageChannels)) throw problem('MISSING_PERMISSIONS');
        existingChannels.set(spec.key, currentChannel);
      }
    }

    for (const [categoryPosition, category] of LAYOUT.entries()) {
      let parent = existingCategories.get(category.key);
      if (!parent) {
        parent = await guild.channels.create({
          name: category.name, type: ChannelType.GuildCategory,
          permissionOverwrites: creationPermissions(guild, me), reason: REASON,
        });
        result.created++;
      } else result.reused++;
      state.categoryIds[category.key] = parent.id;
      await save();
      await guild.channels.setPosition(parent, categoryPosition, { reason: REASON });

      for (let position = 0; position < category.channels.length; position++) {
        const spec = category.channels[position];
        let channel = existingChannels.get(spec.key);
        if (!channel) {
          const settings = {
            name: spec.name, type: spec.type, parent: parent.id, position,
            permissionOverwrites: creationPermissions(guild, me, spec.readOnly), reason: REASON,
          };
          if (spec.type === ChannelType.GuildText) {
            settings.topic = spec.topic;
            settings.rateLimitPerUser = 0;
          }
          channel = await guild.channels.create(settings);
          result.created++;
        } else {
          result.reused++;
          if (channel.name !== spec.name || channel.parentId !== parent.id) {
            // Existing public channels keep every permission overwrite and all messages.
            // No lockPermissions/synchronization: moving a channel must not change access.
            channel = await guild.channels.edit(channel, {
              name: spec.name, parent: parent.id, lockPermissions: false, reason: REASON,
            });
          }
          // discord.js applies edit.position before edit.parent. Sort after moving.
          await guild.channels.setPosition(channel, position, { reason: REASON });
        }
        state.channelIds[spec.key] = channel.id;
        await save();
      }
    }
    state.completedVersion = LAYOUT_VERSION;
    await save();
    result.status = 'complete';
    return result;
  } catch (error) {
    result.code = SAFE_CODES.has(error?.code) ? error.code :
      [50001, 50013].includes(error?.code) || error?.status === 403 ? 'DISCORD_PERMISSION_DENIED' : 'SETUP_RETRY_PENDING';
    return result;
  } finally {
    // No raw Discord error objects, credentials, message contents, or tokens in this file.
    await writeJson(path.join(dataDir, 'server-layout-status.json'), {
      ...result, updatedAt: new Date().toISOString(), channelCount: LAYOUT.reduce((n, item) => n + item.channels.length, 0),
    }).catch(() => {});
  }
}

module.exports = { LAYOUT_VERSION, LAYOUT, provisionServerLayout };

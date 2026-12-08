'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { ChannelType, PermissionFlagsBits: P, OverwriteType } = require('discord.js');
const { lock } = require('./community-core.cjs');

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
const CATEGORY_SPECS = new Map(LAYOUT.map(category => [category.key, category]));
const CHANNEL_SPECS = new Map(LAYOUT.flatMap(category => category.channels.map(spec => [spec.key, { ...spec, categoryKey: category.key }])));
const FEATURE_EVIDENCE = Object.freeze([
  'emoji-import.json', 'level-roles.json', 'community-panel.json', 'bug-reports.json',
  'applications.json', 'applications-panel.json', 'suggestions.json', 'suggestions-panel.json',
  'leveling.json', 'member-hub.json', 'member-hub-panel.json', 'support-desk.json', 'support-desk-panel.json',
  'giveaways.json', 'giveaways-panel.json', 'game-codes.json', 'game-codes-panel.json',
  'game-stats.json', 'game-stats-panel.json', 'server-guard.json', 'server-health.json',
  'bug-reports', 'applications', 'suggestions', 'member-hub', 'support-desk', 'giveaways', 'game-codes', 'game-stats',
  'server-health', 'community-history',
]);

const SAFE_CODES = new Set([
  'STATE_INVALID', 'STATE_WRITE_FAILED', 'GUILD_SELECTION_REQUIRED', 'SAVED_GUILD_UNAVAILABLE',
  'MISSING_PERMISSIONS', 'SAVED_CHANNEL_UNAVAILABLE', 'PRIVATE_CHANNEL_CONFLICT',
  'AMBIGUOUS_EXISTING_CHANNEL', 'CHANNEL_TYPE_CONFLICT', 'DISCORD_PERMISSION_DENIED',
  'CHANNEL_CREATE_UNCERTAIN', 'CHANNEL_STATE_UNCERTAIN',
  'ROLE_STATE_UNCERTAIN',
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
  if (Buffer.byteLength(bytes) > 32768 || !state || state.schema !== 1 || !isSnowflake(state.guildId) ||
      !validIdMap(state.categoryIds) || !validIdMap(state.channelIds) ||
      (state.completedVersion !== null && state.completedVersion !== LAYOUT_VERSION) ||
      Object.keys(state.categoryIds).some(key => !CATEGORY_SPECS.has(key)) ||
      Object.keys(state.channelIds).some(key => !CHANNEL_SPECS.has(key))) throw problem('STATE_INVALID');
  const ids = [...Object.values(state.categoryIds), ...Object.values(state.channelIds)];
  if (new Set(ids).size !== ids.length || (state.completedVersion &&
      (Object.keys(state.categoryIds).length !== CATEGORY_SPECS.size || Object.keys(state.channelIds).length !== CHANNEL_SPECS.size))) throw problem('STATE_INVALID');
  const pending = state.pendingCreate;
  if (pending !== undefined && pending !== null) {
    if (!pending || typeof pending !== 'object' || Array.isArray(pending) || state.completedVersion ||
        !['category', 'channel'].includes(pending.kind) || typeof pending.key !== 'string') throw problem('STATE_INVALID');
    if (pending.kind === 'category' ? !CATEGORY_SPECS.has(pending.key) || pending.parentId !== null || state.categoryIds[pending.key]
      : !CHANNEL_SPECS.has(pending.key) || !isSnowflake(pending.parentId) || state.channelIds[pending.key] ||
        state.categoryIds[CHANNEL_SPECS.get(pending.key).categoryKey] !== pending.parentId) throw problem('STATE_INVALID');
  }
  return state;
}
async function assertFreshInstallation(dataDir) {
  // Existing feature files/directories prove an earlier layout binding. Never
  // inspect private records or infer a new guild from a missing root index.
  const evidence = await Promise.all(FEATURE_EVIDENCE.map(async name => {
    try { await fs.lstat(path.join(dataDir, name)); return true; }
    catch (error) { if (error.code === 'ENOENT') return false; throw problem('STATE_INVALID'); }
  }));
  if (evidence.some(Boolean)) throw problem('STATE_INVALID');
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
  validateChannel(channel, guild);
  if (!acceptsType(channel.type, expectedType)) throw problem('CHANNEL_TYPE_CONFLICT');
  if (!isPublic(channel, guild)) throw problem('PRIVATE_CHANNEL_CONFLICT');
  return channel;
}
function validateChannel(channel, guild) {
  if (!channel || !isSnowflake(channel.id) || channel.guildId !== guild.id || channel.guild?.id !== guild.id ||
      typeof channel.name !== 'string' || !channel.name.length || channel.name.length > 100 ||
      !Number.isInteger(channel.type) || (channel.parentId !== null && !isSnowflake(channel.parentId)) ||
      typeof channel.permissionsFor !== 'function' || typeof channel.permissionOverwrites?.cache?.entries !== 'function') throw problem('CHANNEL_STATE_UNCERTAIN');
  for (const [id, overwrite] of channel.permissionOverwrites.cache.entries()) {
    if (!isSnowflake(id) || overwrite?.id !== id || ![OverwriteType.Role, OverwriteType.Member].includes(overwrite.type) ||
        typeof overwrite.allow?.bitfield !== 'bigint' || overwrite.allow.bitfield < 0n ||
        typeof overwrite.deny?.bitfield !== 'bigint' || overwrite.deny.bitfield < 0n) throw problem('CHANNEL_STATE_UNCERTAIN');
  }
  return channel;
}
async function fetchChannels(guild) {
  const channels = await guild.channels.fetch();
  if (!channels || typeof channels.entries !== 'function' || typeof channels.get !== 'function') throw problem('CHANNEL_STATE_UNCERTAIN');
  for (const [id, channel] of channels.entries()) {
    if (id !== channel?.id) throw problem('CHANNEL_STATE_UNCERTAIN');
    validateChannel(channel, guild);
  }
  return channels;
}
async function fetchSetupBotMember(guild, botId) {
  // SDK member/channel permissions use the guild role cache. Fetching only the
  // member does not refresh changed role definitions or @everyone visibility.
  const roles = await guild.roles.fetch();
  if (!roles || typeof roles.entries !== 'function' || typeof roles.get !== 'function' ||
      !Number.isSafeInteger(roles.size) || roles.size < 1 || roles.size > 1000 || !roles.get(guild.id) ||
      typeof guild.roles.cache?.get !== 'function') throw problem('ROLE_STATE_UNCERTAIN');
  for (const [id, role] of roles.entries()) {
    if (!isSnowflake(id) || role?.id !== id || role.guild?.id !== guild.id ||
        typeof role.permissions?.bitfield !== 'bigint' || role.permissions.bitfield < 0n) throw problem('ROLE_STATE_UNCERTAIN');
  }
  const me = await guild.members.fetchMe({ force: true });
  if (me?.id !== botId || me.guild?.id !== guild.id || !Array.isArray(me._roles) || me._roles.length > 1000 ||
      new Set(me._roles).size !== me._roles.length || me._roles.some(id => !isSnowflake(id) || id === guild.id)) throw problem('ROLE_STATE_UNCERTAIN');
  for (const id of [guild.id, ...me._roles]) {
    const role = roles.get(id); const cached = guild.roles.cache.get(id);
    if (!role || cached?.id !== id || cached.guild?.id !== guild.id ||
        cached.permissions?.bitfield !== role.permissions.bitfield) throw problem('ROLE_STATE_UNCERTAIN');
  }
  if (guild.roles.everyone?.id !== guild.id || guild.roles.everyone.permissions?.bitfield !== roles.get(guild.id).permissions.bitfield ||
      typeof me.permissions?.bitfield !== 'bigint' || me.permissions.bitfield < 0n ||
      typeof me.permissions.has !== 'function') throw problem('ROLE_STATE_UNCERTAIN');
  return me;
}
function planChannels(all, state, guild, me) {
  const categories = new Map(); const channels = new Map();
  for (const category of LAYOUT) {
    const parent = findExisting(all, state.categoryIds[category.key],
      channel => categoryName(channel.name) === categoryName(category.name), guild, ChannelType.GuildCategory);
    if (parent && !parent.permissionsFor(me)?.has(P.ManageChannels)) throw problem('MISSING_PERMISSIONS');
    categories.set(category.key, parent);
    for (const spec of category.channels) {
      const aliases = spec.key === 'announcements' ? ['announcements', 'announcement'] :
        spec.key === 'hangout' ? ['hangout', 'general'] : [spec.key];
      const channel = findExisting(all, state.channelIds[spec.key], item => aliases.includes(slug(item.name)), guild, compatibleTypes(spec));
      if (channel && !channel.permissionsFor(me)?.has(P.ManageChannels)) throw problem('MISSING_PERMISSIONS');
      channels.set(spec.key, channel);
    }
  }
  return { all, categories, channels };
}
function bindPlan(state, plan) {
  let changed = false;
  const pending = state.pendingCreate;
  if (pending) {
    const found = plan[pending.kind === 'category' ? 'categories' : 'channels'].get(pending.key);
    const spec = (pending.kind === 'category' ? CATEGORY_SPECS : CHANNEL_SPECS).get(pending.key);
    if (!found || found.name !== spec.name || found.type !== (pending.kind === 'category' ? ChannelType.GuildCategory : spec.type) ||
        found.parentId !== pending.parentId) throw problem('CHANNEL_CREATE_UNCERTAIN');
    state.pendingCreate = null; changed = true;
  }
  for (const [target, source] of [['categoryIds', 'categories'], ['channelIds', 'channels']]) {
    for (const [key, channel] of plan[source]) if (channel && !state[target][key]) {
      state[target][key] = channel.id; changed = true;
    }
  }
  return changed;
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

async function provisionServerLayoutPass(client, options = {}) {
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
      if (!guild || guild.id !== state.guildId || guild.available === false) throw problem('SAVED_GUILD_UNAVAILABLE');
    } else {
      await assertFreshInstallation(dataDir);
      if (guilds.length !== 1 || guilds[0].available === false) throw problem('GUILD_SELECTION_REQUIRED');
      guild = guilds[0];
      if (!isSnowflake(guild.id)) throw problem('STATE_INVALID');
      state = { schema: 1, guildId: guild.id, categoryIds: {}, channelIds: {}, completedVersion: null, pendingCreate: null };
      result.guildId = guild.id;
      await save();
    }
    if (state.completedVersion === LAYOUT_VERSION) {
      result.status = 'complete'; result.alreadyComplete = true; return result;
    }
    if (!isSnowflake(client.user?.id)) throw problem('STATE_INVALID');
    const refresh = async () => {
      const me = await fetchSetupBotMember(guild, client.user.id);
      if (![P.ManageChannels, P.ViewChannel, P.ReadMessageHistory, P.SendMessages]
        .every(bit => me.permissions?.has(bit))) throw problem('MISSING_PERMISSIONS');
      const plan = planChannels(await fetchChannels(guild), state, guild, me);
      // Bind recovered/existing IDs before edits, moves or another creation.
      if (bindPlan(state, plan)) await save();
      return { ...plan, me };
    };
    const create = async (plan, kind, key, settings) => {
      if (state.pendingCreate) throw problem('CHANNEL_CREATE_UNCERTAIN');
      state.pendingCreate = { kind, key, parentId: settings.parent || null };
      await save();
      let channel;
      try { channel = await guild.channels.create(settings); }
      catch (error) {
        if ([400, 401, 403, 404, 405, 413, 415, 422, 429].includes(Number(error?.status))) {
          state.pendingCreate = null; await save();
        }
        throw error;
      }
      validateChannel(channel, guild);
      if (plan.all.has(channel.id) || [...Object.values(state.categoryIds), ...Object.values(state.channelIds)].includes(channel.id) ||
          channel.name !== settings.name || channel.type !== settings.type || channel.parentId !== (settings.parent || null)) throw problem('CHANNEL_STATE_UNCERTAIN');
      ensureAccessible(channel, guild, settings.type);
      state[kind === 'category' ? 'categoryIds' : 'channelIds'][key] = channel.id;
      state.pendingCreate = null; result.created++; await save();
      return channel;
    };
    let plan = await refresh();
    for (const [categoryPosition, category] of LAYOUT.entries()) {
      if (categoryPosition) plan = await refresh();
      let parent = plan.categories.get(category.key);
      if (!parent) parent = await create(plan, 'category', category.key, {
        name: category.name, type: ChannelType.GuildCategory,
        permissionOverwrites: creationPermissions(guild, plan.me), reason: REASON,
      });
      else result.reused++;
      const positioned = await guild.channels.setPosition(parent, categoryPosition, { reason: REASON });
      if (positioned?.id !== parent.id) throw problem('CHANNEL_STATE_UNCERTAIN');
      ensureAccessible(positioned, guild, ChannelType.GuildCategory);
      for (let position = 0; position < category.channels.length; position++) {
        const spec = category.channels[position];
        plan = await refresh();
        parent = plan.categories.get(category.key);
        let channel = plan.channels.get(spec.key);
        if (!channel) {
          const settings = { name: spec.name, type: spec.type, parent: parent.id, position,
            permissionOverwrites: creationPermissions(guild, plan.me, spec.readOnly), reason: REASON };
          if (spec.type === ChannelType.GuildText) { settings.topic = spec.topic; settings.rateLimitPerUser = 0; }
          await create(plan, 'channel', spec.key, settings);
        } else {
          result.reused++;
          const savedId = channel.id;
          if (channel.name !== spec.name || channel.parentId !== parent.id) {
            channel = await guild.channels.edit(channel, { name: spec.name, parent: parent.id, lockPermissions: false, reason: REASON });
            if (channel?.id !== savedId || channel.name !== spec.name || channel.parentId !== parent.id) throw problem('CHANNEL_STATE_UNCERTAIN');
            ensureAccessible(channel, guild, compatibleTypes(spec));
          }
          const positioned = await guild.channels.setPosition(channel, position, { reason: REASON });
          if (positioned?.id !== savedId) throw problem('CHANNEL_STATE_UNCERTAIN');
          ensureAccessible(positioned, guild, compatibleTypes(spec));
        }
      }
    }
    state.completedVersion = LAYOUT_VERSION; await save();
    result.status = 'complete'; return result;
  } catch (error) {
    result.code = SAFE_CODES.has(error?.code) ? error.code :
      [50001, 50013].includes(error?.code) || error?.status === 403 ? 'DISCORD_PERMISSION_DENIED' : 'SETUP_RETRY_PENDING';
    return result;
  } finally {
    await writeJson(path.join(dataDir, 'server-layout-status.json'), {
      ...result, updatedAt: new Date().toISOString(), channelCount: CHANNEL_SPECS.size,
    }).catch(() => {});
  }
}
async function provisionServerLayout(client, options = {}) {
  const dataDir = path.resolve(options.dataDir || defaultDataDir());
  return lock(dataDir + ':server-layout', () => provisionServerLayoutPass(client, { ...options, dataDir }));
}

module.exports = { LAYOUT_VERSION, LAYOUT, provisionServerLayout, fetchSetupBotMember };

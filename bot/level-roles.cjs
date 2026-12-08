'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { PermissionFlagsBits: P } = require('discord.js');
const { validateLayoutState } = require('./layout-state.cjs');

const LEVEL_ROLES_VERSION = 'pet-crackers-level-roles-1';
const LEVEL_ROLES = Object.freeze([
  { level: 1, name: 'Level 1', color: 0xA3E5D1 },
  { level: 5, name: 'Level 5', color: 0x8DDFF2 },
  { level: 10, name: 'Level 10', color: 0x8EB2FF },
  { level: 25, name: 'Level 25', color: 0xB392F0 },
  { level: 50, name: 'Level 50', color: 0xD6A0E8 },
  { level: 75, name: 'Level 75', color: 0xF3C87A },
  { level: 100, name: 'Level 100', color: 0xF09FAE },
].map(Object.freeze));
const LEVEL_KEYS = new Set(LEVEL_ROLES.map(spec => String(spec.level)));
const SAFE_CODES = new Set([
  'STATE_INVALID', 'STATE_WRITE_FAILED', 'LAYOUT_PENDING', 'GUILD_BINDING_CONFLICT',
  'SAVED_GUILD_UNAVAILABLE', 'MISSING_PERMISSIONS', 'SAVED_ROLE_UNAVAILABLE',
  'ROLE_NAME_CONFLICT', 'ROLE_STATE_UNCERTAIN', 'ROLE_CAPACITY', 'ROLE_CREATE_UNCERTAIN',
  'DISCORD_PERMISSION_DENIED', 'LEVEL_ROLES_RATE_LIMITED', 'LEVEL_ROLES_RETRY_PENDING',
]);

function problem(code) { return Object.assign(new Error(code), { code }); }
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function isSnowflake(value) { return typeof value === 'string' && /^[0-9]{16,22}$/.test(value); }
function defaultDataDir() {
  return process.env.PET_CRACKERS_DATA_DIR || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'PetCrackersBot');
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
  return validateLayoutState(layout);
}

function validateState(state) {
  if (!isObject(state) || state.schema !== 1 || state.version !== LEVEL_ROLES_VERSION ||
      !isSnowflake(state.guildId) || !isObject(state.roleIds) ||
      (state.completedVersion !== null && state.completedVersion !== LEVEL_ROLES_VERSION)) throw problem('STATE_INVALID');
  const ids = new Set();
  for (const [level, id] of Object.entries(state.roleIds)) {
    if (!LEVEL_KEYS.has(level) || !isSnowflake(id) || id === state.guildId || ids.has(id)) throw problem('STATE_INVALID');
    ids.add(id);
  }
  if (state.completedVersion && ids.size !== LEVEL_ROLES.length) throw problem('STATE_INVALID');
  if (state.pendingCreate !== undefined && state.pendingCreate !== null &&
      (!LEVEL_KEYS.has(state.pendingCreate) || state.roleIds[state.pendingCreate] || state.completedVersion)) throw problem('STATE_INVALID');
  return state;
}

function safeRole(role, guildId) {
  return role.id !== guildId && role.managed === false && role.permissions?.bitfield === 0n;
}

async function fetchRoles(guild) {
  // With no ID, discord.js always calls GET /guilds/{id}/roles. Its cache alone
  // cannot reconcile a POST that succeeded after the connection was lost.
  const fetched = await guild.roles.fetch();
  if (!fetched || typeof fetched.values !== 'function') throw problem('ROLE_STATE_UNCERTAIN');
  const roles = new Map();
  for (const role of fetched.values()) {
    if (!role || !isSnowflake(role.id) || typeof role.name !== 'string' || roles.has(role.id) ||
        (role.guild?.id !== undefined && role.guild.id !== guild.id) ||
        (role.guildId !== undefined && role.guildId !== guild.id)) throw problem('ROLE_STATE_UNCERTAIN');
    roles.set(role.id, role);
  }
  // A full guild-role response always includes @everyone. An empty or obviously
  // incomplete snapshot must not be interpreted as permission to create roles.
  if (!roles.has(guild.id)) throw problem('ROLE_STATE_UNCERTAIN');
  return roles;
}

function preflight(roles, state) {
  const existing = new Map();
  // Inspect the entire requested set before creating anything. A conflict at
  // Level 1 must not leave six newly created roles from the same attempt.
  for (const spec of LEVEL_ROLES) {
    const matches = [...roles.values()].filter(role => role.name === spec.name);
    if (matches.length > 1 || matches.some(role => !safeRole(role, state.guildId))) throw problem('ROLE_NAME_CONFLICT');
    const savedId = state.roleIds[spec.level];
    let role;
    if (savedId) {
      role = roles.get(savedId);
      if (!role) throw problem('SAVED_ROLE_UNAVAILABLE');
      if (role.name !== spec.name || !safeRole(role, state.guildId) || matches[0]?.id !== savedId) {
        throw problem('ROLE_NAME_CONFLICT');
      }
    } else {
      // Exact, unique, permissionless names recover a lost successful create.
      // Reusing an existing safe role never changes its colour or settings.
      role = matches[0];
    }
    if (role) existing.set(spec.level, role);
  }
  return existing;
}

function safeErrorCode(error) {
  if (SAFE_CODES.has(error?.code)) return error.code;
  if (error?.status === 403 || [50001, 50013].includes(Number(error?.code))) return 'DISCORD_PERMISSION_DENIED';
  if (error?.status === 429 || Number(error?.code) === 429) return 'LEVEL_ROLES_RATE_LIMITED';
  if (Number(error?.code) === 30005) return 'ROLE_CAPACITY';
  return 'LEVEL_ROLES_RETRY_PENDING';
}

async function provisionLevelRoles(client, options = {}) {
  const result = { status: 'pending', version: LEVEL_ROLES_VERSION, guildId: null, created: 0, reused: 0, total: LEVEL_ROLES.length };
  let statusFilename;
  try {
    const dataDir = path.resolve(options.dataDir || defaultDataDir());
    const filename = path.join(dataDir, 'level-roles.json');
    statusFilename = path.join(dataDir, 'level-roles-status.json');
    const [saved, layoutData] = await Promise.all([
      readJson(filename), readJson(path.join(dataDir, 'server-layout.json')),
    ]);
    let state = saved === null ? null : validateState(saved);
    const layout = validateLayout(layoutData);
    if (state && state.guildId !== layout.guildId) throw problem('GUILD_BINDING_CONFLICT');
    result.guildId = layout.guildId;
    const guild = client.guilds.cache.get(layout.guildId);
    if (!guild || guild.available === false) throw problem('SAVED_GUILD_UNAVAILABLE');
    if (state?.completedVersion === LEVEL_ROLES_VERSION) {
      // Later manual deletions, renames and colour changes are intentional.
      // A completed installation never recreates or edits those roles.
      result.status = 'complete';
      result.reused = LEVEL_ROLES.length;
      result.alreadyComplete = true;
      return result;
    }
    if (!state) {
      state = { schema: 1, version: LEVEL_ROLES_VERSION, guildId: guild.id, roleIds: {}, completedVersion: null, pendingCreate: null };
    }
    const save = async () => {
      state.updatedAt = new Date().toISOString();
      try { await writeJson(filename, state); }
      catch { throw problem('STATE_WRITE_FAILED'); }
    };

    for (;;) {
      // Refresh before every create, including each retry, and preflight all
      // saved IDs and names again if another administrator changed the guild.
      const roles = await fetchRoles(guild);
      // Fetching a member alone does not refresh its SDK role definitions. A
      // previously missing permission must become recoverable after staff grant
      // it, without requiring an unrelated gateway event or process restart.
      const me = await guild.members.fetchMe({ force: true });
      if (!me?.permissions?.has(P.ManageRoles)) throw problem('MISSING_PERMISSIONS');
      const existing = preflight(roles, state);
      // No response, or no role visible yet, does not prove the POST failed.
      // Reconcile a pending name from the authoritative list before any new
      // creation. Never turn an uncertain absence into a repeated POST.
      if (state.pendingCreate && !existing.has(Number(state.pendingCreate))) throw problem('ROLE_CREATE_UNCERTAIN');
      for (const [level, role] of existing) state.roleIds[level] = role.id;
      if (state.pendingCreate) state.pendingCreate = null;
      result.reused = existing.size - result.created;
      // Bind the guild and every recovered ID before the first/next mutation.
      await save();
      const next = [...LEVEL_ROLES].reverse().find(spec => !existing.has(spec.level));
      if (!next) break;
      state.pendingCreate = String(next.level);
      await save();
      try {
        // The durable marker can outlive a known role or permission change.
        // Cache evidence only invalidates the earlier complete REST preflight;
        // a new matching role must be adopted by a later authoritative read.
        if (!me?.permissions?.has(P.ManageRoles)) throw problem('MISSING_PERMISSIONS');
        const current = guild.roles.cache;
        if (!current || typeof current.values !== 'function') throw problem('ROLE_STATE_UNCERTAIN');
        if (preflight(current, state).has(next.level)) throw problem('ROLE_STATE_UNCERTAIN');
      } catch (error) {
        // No POST has started. Retire only this new, definitely unsent marker;
        // a failed retirement write leaves its durable uncertainty untouched.
        state.pendingCreate = null;
        await save();
        throw error;
      }
      let role;
      try {
        role = await guild.roles.create({
          name: next.name, colors: { primaryColor: next.color }, permissions: 0n,
          mentionable: false, hoist: false, reason: 'Requested Pet Crackers level roles',
        });
      } catch (error) {
        if ([400, 401, 403, 404, 405, 413, 415, 422, 429].includes(Number(error?.status))) {
          state.pendingCreate = null;
          await save();
        }
        throw error;
      }
      if (!role || !isSnowflake(role.id) || role.name !== next.name || roles.has(role.id) ||
          !safeRole(role, guild.id) || role.hoist !== false || role.mentionable !== false ||
          (role.guild?.id !== undefined && role.guild.id !== guild.id) ||
          (role.guildId !== undefined && role.guildId !== guild.id)) throw problem('ROLE_STATE_UNCERTAIN');
      // No explicit position is sent. Creating highest levels first uses
      // Discord's default bottom placement without reordering existing roles.
      state.roleIds[next.level] = role.id;
      state.pendingCreate = null;
      result.created++;
      await save();
    }
    state.completedVersion = LEVEL_ROLES_VERSION;
    await save();
    result.status = 'complete';
  } catch (error) {
    result.code = safeErrorCode(error);
  } finally {
    if (statusFilename) await writeJson(statusFilename, { ...result, updatedAt: new Date().toISOString() }).catch(() => {});
  }
  return result;
}

module.exports = { LEVEL_ROLES_VERSION, LEVEL_ROLES, provisionLevelRoles, validateLevelRoleState: validateState };

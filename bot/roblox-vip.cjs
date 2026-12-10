'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { PermissionFlagsBits: P, MessageFlags } = require('discord.js');
const { dataDirectory, snowflake } = require('./community-core.cjs');
const { validateLayoutState } = require('./layout-state.cjs');

const CODE_TTL_MS = 15 * 60_000;
const MAX_BODY_BYTES = 4096;
const EVENT_CLOCK_SKEW_MS = 30 * 60_000;
const EVENT_RECEIPT_TTL_MS = 30 * 24 * 60 * 60_000;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT_PER_IP = 240;
const RATE_LIMIT_PER_ROBLOX_USER = 30;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROBLOX_ID = /^[1-9][0-9]{0,14}$/;
const USERNAME = /^[A-Za-z0-9_]{3,20}$/;
const CODE_HASH = value => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
const safeError = code => Object.assign(new Error(code), { code });

function parsePositiveId(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) return null;
  return value;
}

function parseDiscordId(value) {
  return typeof value === 'string' && /^[1-9][0-9]{5,19}$/.test(value) ? value : null;
}

// A configured Discord guild ID wins. When it is absent, use only the bot's
// existing validated Pet Crackers layout binding, never the first cached guild.
// This makes /link available in the original server before VIP role setup.
function savedGuildId(dataDir) {
  try {
    const filename = path.join(dataDir, 'server-layout.json');
    const stat = fsSync.lstatSync(filename);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32768) return null;
    const bytes = fsSync.readFileSync(filename);
    if (bytes.length > 32768) return null;
    const layout = validateLayoutState(JSON.parse(bytes.toString('utf8')));
    return parseDiscordId(layout.guildId);
  } catch { return null; }
}

function loadConfig(env = process.env) {
  const dataDir = dataDirectory({ dataDir: env.PET_CRACKERS_DATA_DIR || undefined });
  const explicitlyConfigured = typeof env.DISCORD_GUILD_ID === 'string' && env.DISCORD_GUILD_ID.length > 0;
  const guildId = explicitlyConfigured ? parseDiscordId(env.DISCORD_GUILD_ID)
    : env.PET_CRACKERS_MIGRATION_MODE === 'pending' ? null : savedGuildId(dataDir);
  const vipRoleId = parseDiscordId(env.VIP_ROLE_ID || '');
  const gamePassId = parsePositiveId(env.VIP_GAMEPASS_ID || '');
  const universeId = parsePositiveId(env.ROBLOX_UNIVERSE_ID || '');
  const port = Number(env.PORT || 0);
  let endpoint = null;
  try { endpoint = new URL(env.VIP_SYNC_PUBLIC_URL || ''); } catch { /* Missing configuration stays disabled. */ }
  const endpointValid = endpoint?.protocol === 'https:' && endpoint.pathname === '/roblox/vip-sync' &&
    endpoint.search === '' && endpoint.hash === '';
  const secret = typeof env.ROBLOX_SYNC_SECRET === 'string' ? env.ROBLOX_SYNC_SECRET : '';
  const openCloudApiKey = typeof env.ROBLOX_OPEN_CLOUD_API_KEY === 'string' ? env.ROBLOX_OPEN_CLOUD_API_KEY.trim() : '';
  const syncEnabled = Boolean(guildId && vipRoleId && gamePassId && universeId && secret.length >= 32 &&
    endpointValid && Number.isInteger(port) && port > 0 && port <= 65535);
  return Object.freeze({ guildId, vipRoleId, gamePassId, universeId, endpoint: endpointValid ? endpoint : null,
    secret, openCloudApiKey, port: Number.isInteger(port) ? port : 0, syncEnabled,
    dataDir });
}

function openVipDatabase(filename) {
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS roblox_links (
      discord_user_id TEXT PRIMARY KEY,
      roblox_user_id TEXT NOT NULL UNIQUE,
      roblox_username TEXT NOT NULL,
      verified_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS link_codes (
      discord_user_id TEXT PRIMARY KEY,
      roblox_user_id TEXT NOT NULL UNIQUE,
      roblox_username TEXT NOT NULL,
      code_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS vip_status (
      roblox_user_id TEXT PRIMARY KEY,
      is_vip INTEGER NOT NULL CHECK (is_vip IN (0, 1)),
      source TEXT NOT NULL CHECK (source IN ('gamepass', 'allowlist', 'none')),
      gamepass_id TEXT NOT NULL,
      universe_id TEXT NOT NULL,
      observed_at INTEGER NOT NULL,
      event_id TEXT NOT NULL,
      received_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vip_event_receipts (
      event_id TEXT PRIMARY KEY,
      roblox_user_id TEXT NOT NULL,
      payload_hash TEXT NOT NULL,
      observed_at INTEGER NOT NULL,
      received_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vip_role_outbox (
      discord_user_id TEXT PRIMARY KEY,
      revision INTEGER NOT NULL DEFAULT 1,
      queued_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT
    );
    CREATE INDEX IF NOT EXISTS vip_status_observed_at ON vip_status(observed_at);
    CREATE INDEX IF NOT EXISTS vip_role_outbox_queued_at ON vip_role_outbox(queued_at);
  `);
  return db;
}

function withTransaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = action(); db.exec('COMMIT'); return result; }
  catch (error) { try { db.exec('ROLLBACK'); } catch { /* The original failure is safer to report. */ } throw error; }
}

function queueRoleSync(db, discordId, at) {
  db.prepare(`INSERT INTO vip_role_outbox(discord_user_id, revision, queued_at, attempts, last_error)
    VALUES(?, 1, ?, 0, NULL)
    ON CONFLICT(discord_user_id) DO UPDATE SET revision=vip_role_outbox.revision+1,
      queued_at=excluded.queued_at, attempts=0, last_error=NULL`).run(discordId, at);
}

function payloadHash(payload) {
  return crypto.createHash('sha256').update([
    payload.userId, String(payload.isVip), payload.source, payload.gamepassId,
    payload.universeId, payload.observedAt, payload.eventId,
  ].join('\n')).digest('hex');
}

function normalizeVipPayload(value, config, now) {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw safeError('PAYLOAD_INVALID');
  const allowed = ['userId', 'isVip', 'source', 'gamepassId', 'universeId', 'observedAt', 'eventId'];
  if (Object.keys(value).length !== allowed.length || allowed.some(key => !Object.hasOwn(value, key))) throw safeError('PAYLOAD_INVALID');
  const userId = typeof value.userId === 'number' && Number.isSafeInteger(value.userId) && value.userId > 0
    ? String(value.userId) : typeof value.userId === 'string' ? value.userId : '';
  const gamepassId = typeof value.gamepassId === 'number' && Number.isSafeInteger(value.gamepassId) ? String(value.gamepassId) : '';
  const universeId = typeof value.universeId === 'number' && Number.isSafeInteger(value.universeId) ? String(value.universeId) : '';
  const { isVip, source, observedAt, eventId } = value;
  if (!ROBLOX_ID.test(userId) || typeof isVip !== 'boolean' || !['gamepass', 'allowlist', 'none'].includes(source) ||
      (isVip && source === 'none') || (!isVip && source !== 'none') || gamepassId !== config.gamePassId ||
      universeId !== config.universeId || !Number.isSafeInteger(observedAt) || observedAt < 1 ||
      observedAt > now + EVENT_CLOCK_SKEW_MS || observedAt < now - EVENT_CLOCK_SKEW_MS ||
      typeof eventId !== 'string' || !GUID.test(eventId)) throw safeError('PAYLOAD_INVALID');
  return { userId, isVip, source, gamepassId, universeId, observedAt, eventId };
}

function secureSecretEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string') return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

function readRequestBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > maxBytes) { req.resume(); reject(safeError('BODY_TOO_LARGE')); return; }
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) { req.destroy(); reject(safeError('BODY_TOO_LARGE')); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => reject(safeError('REQUEST_READ_FAILED')));
  });
}

function createRobloxVipBridge(client, options = {}) {
  const env = options.env || process.env;
  const config = loadConfig(env);
  const fetchImpl = options.fetch || globalThis.fetch;
  const now = options.now || Date.now;
  const randomBytes = options.randomBytes || crypto.randomBytes;
  let db = options.db || null;
  let server = null;
  let retryTimer = null;
  let stopped = false;
  let acceptingRequests = true;
  let ingressClose = null;
  const locks = new Map();
  const rate = new Map();

  function database() {
    if (db) return db;
    require('node:fs').mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    db = openVipDatabase(path.join(config.dataDir, 'roblox-vip.sqlite'));
    try { require('node:fs').chmodSync(path.join(config.dataDir, 'roblox-vip.sqlite'), 0o600); } catch { /* Platform ACLs may supersede POSIX modes. */ }
    return db;
  }

  function serialize(key, action) {
    const previous = locks.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(action);
    locks.set(key, current);
    return current.finally(() => { if (locks.get(key) === current) locks.delete(key); });
  }

  async function robloxJson(url, body, extraHeaders = {}) {
    if (typeof fetchImpl !== 'function') throw safeError('ROBLOX_API_UNAVAILABLE');
    let response;
    try {
      response = await fetchImpl(url, {
        method: body ? 'POST' : 'GET',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Cache-Control': 'no-cache', ...extraHeaders },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(8000),
      });
      if (!response?.ok) throw safeError('ROBLOX_API_UNAVAILABLE');
      const text = await response.text();
      if (Buffer.byteLength(text) > 256 * 1024) throw safeError('ROBLOX_API_UNAVAILABLE');
      return JSON.parse(text);
    } catch { throw safeError('ROBLOX_API_UNAVAILABLE'); }
  }

  async function resolveUsername(username) {
    if (typeof username !== 'string' || !USERNAME.test(username)) throw safeError('USERNAME_INVALID');
    const result = await robloxJson('https://users.roblox.com/v1/usernames/users', {
      usernames: [username], excludeBannedUsers: true,
    });
    const user = Array.isArray(result?.data) && result.data.length === 1 ? result.data[0] : null;
    if (!user || !ROBLOX_ID.test(String(user.id)) || typeof user.name !== 'string' ||
        user.name.toLowerCase() !== username.toLowerCase()) throw safeError('ROBLOX_USER_NOT_FOUND');
    return { userId: String(user.id), username: user.name };
  }

  function commandSpecs() {
    return [
      { name: 'link', description: 'Link your Discord account to your Roblox account.', options: [
        { type: 3, name: 'username', description: 'Your exact Roblox username.', required: true, min_length: 3, max_length: 20 },
      ] },
      { name: 'verify', description: 'Verify Roblox account ownership with your one-time code.', options: [
        { type: 3, name: 'code', description: 'The temporary code from /link.', required: true, min_length: 20, max_length: 64 },
      ] },
      { name: 'unlink', description: 'Unlink your Roblox account and remove its VIP role.', options: [] },
    ];
  }

  async function registerCommands() {
    if (!config.guildId || !client?.guilds?.fetch) return { status: 'disabled' };
    const guild = await client.guilds.fetch(config.guildId).catch(() => null);
    if (!guild || guild.id !== config.guildId || !guild.commands?.fetch || !guild.commands?.create) return { status: 'guild-unavailable' };
    const current = await guild.commands.fetch();
    for (const spec of commandSpecs()) {
      const existing = current.find(command => command.name === spec.name);
      if (!existing) { await guild.commands.create(spec); continue; }
      if (existing.type !== 1 || existing.description !== spec.description ||
          JSON.stringify(existing.options || []) !== JSON.stringify(spec.options)) throw safeError('COMMAND_CONFLICT');
    }
    return { status: 'ready' };
  }

  function createCode() { return randomBytes(24).toString('base64url'); }

  async function link(interaction) {
    const discordId = interaction.user.id;
    const username = interaction.options.getString('username', true).trim();
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!config.openCloudApiKey) throw safeError('VIP_SETUP_PENDING');
    const user = await resolveUsername(username);
    const conn = database();
    const existing = conn.prepare('SELECT discord_user_id FROM roblox_links WHERE roblox_user_id=?').get(user.userId);
    if (existing && existing.discord_user_id !== discordId) throw safeError('ROBLOX_ALREADY_LINKED');
    if (existing) throw safeError('ALREADY_LINKED');
    const code = createCode();
    const createdAt = now();
    const expiresAt = createdAt + CODE_TTL_MS;
    withTransaction(conn, () => {
      conn.prepare('DELETE FROM link_codes WHERE expires_at<=?').run(createdAt);
      const linked = conn.prepare('SELECT discord_user_id FROM roblox_links WHERE roblox_user_id=?').get(user.userId);
      if (linked) throw safeError(linked.discord_user_id === discordId ? 'ALREADY_LINKED' : 'ROBLOX_ALREADY_LINKED');
      conn.prepare(`INSERT INTO link_codes(discord_user_id, roblox_user_id, roblox_username, code_hash, created_at, expires_at, used_at)
        VALUES(?, ?, ?, ?, ?, ?, NULL)
        ON CONFLICT(discord_user_id) DO UPDATE SET roblox_user_id=excluded.roblox_user_id,
          roblox_username=excluded.roblox_username, code_hash=excluded.code_hash,
          created_at=excluded.created_at, expires_at=excluded.expires_at, used_at=NULL`)
        .run(discordId, user.userId, user.username, CODE_HASH(code), createdAt, expiresAt);
    });
    await interaction.editReply({ content: `🔗 To verify **${user.username}**, add this temporary code to your Roblox profile description, then run /verify before it expires in 15 minutes:\n\n**${code}**\n\nThe code is private to you. Remove it from your profile after verification.` });
  }

  async function verify(interaction) {
    const discordId = interaction.user.id;
    const code = interaction.options.getString('code', true).trim();
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(code)) throw safeError('CODE_INVALID');
    const conn = database();
    const candidate = conn.prepare('SELECT * FROM link_codes WHERE discord_user_id=? AND code_hash=?').get(discordId, CODE_HASH(code));
    if (!candidate || candidate.used_at !== null || candidate.expires_at <= now()) throw safeError('CODE_INVALID');
    if (!config.openCloudApiKey) throw safeError('ROBLOX_API_UNAVAILABLE');
    const profile = await robloxJson(`https://apis.roblox.com/cloud/v2/users/${encodeURIComponent(candidate.roblox_user_id)}`,
      null, { 'x-api-key': config.openCloudApiKey });
    // Open Cloud calls the bio `about`. Roblox omits it when unset or hidden by
    // the account's audience setting; an omitted field is never proof of ownership.
    if (!profile || String(profile.id) !== candidate.roblox_user_id || typeof profile.about !== 'string' || !profile.about.includes(code)) {
      throw safeError('PROFILE_CODE_MISSING');
    }
    const verifiedAt = now();
    withTransaction(conn, () => {
      const current = conn.prepare('SELECT * FROM link_codes WHERE discord_user_id=? AND code_hash=?').get(discordId, CODE_HASH(code));
      if (!current || current.used_at !== null || current.expires_at <= verifiedAt ||
          current.roblox_user_id !== candidate.roblox_user_id) throw safeError('CODE_INVALID');
      const linkedRoblox = conn.prepare('SELECT discord_user_id FROM roblox_links WHERE roblox_user_id=?').get(candidate.roblox_user_id);
      if (linkedRoblox && linkedRoblox.discord_user_id !== discordId) throw safeError('ROBLOX_ALREADY_LINKED');
      const linkedDiscord = conn.prepare('SELECT roblox_user_id FROM roblox_links WHERE discord_user_id=?').get(discordId);
      if (linkedDiscord && linkedDiscord.roblox_user_id !== candidate.roblox_user_id) throw safeError('ALREADY_LINKED');
      conn.prepare(`INSERT INTO roblox_links(discord_user_id, roblox_user_id, roblox_username, verified_at)
        VALUES(?, ?, ?, ?) ON CONFLICT(discord_user_id) DO UPDATE SET
        roblox_user_id=excluded.roblox_user_id, roblox_username=excluded.roblox_username, verified_at=excluded.verified_at`)
        .run(discordId, candidate.roblox_user_id, candidate.roblox_username, verifiedAt);
      conn.prepare('UPDATE link_codes SET used_at=? WHERE discord_user_id=?').run(verifiedAt, discordId);
      conn.prepare('DELETE FROM link_codes WHERE discord_user_id=?').run(discordId);
      queueRoleSync(conn, discordId, verifiedAt);
    });
    await syncRole(discordId);
    await interaction.editReply({ content: `✅ Roblox account **${candidate.roblox_username}** is now linked. Your existing VIP status will be checked and synchronized with the server's crown VIP role.` });
  }

  async function unlink(interaction) {
    const discordId = interaction.user.id;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const conn = database();
    const existing = conn.prepare('SELECT roblox_user_id, roblox_username FROM roblox_links WHERE discord_user_id=?').get(discordId);
    if (!existing) {
      conn.prepare('DELETE FROM link_codes WHERE discord_user_id=?').run(discordId);
      await interaction.editReply({ content: '🔗 No Roblox account is linked to your Discord account.' });
      return;
    }
    withTransaction(conn, () => {
      conn.prepare('DELETE FROM roblox_links WHERE discord_user_id=?').run(discordId);
      conn.prepare('DELETE FROM link_codes WHERE discord_user_id=?').run(discordId);
      queueRoleSync(conn, discordId, now());
    });
    let syncResult;
    try { syncResult = await syncRole(discordId); } catch { syncResult = { status: 'pending' }; }
    const suffix = syncResult?.status === 'complete' ? ' The VIP role was removed if present.' : ' Role removal is safely queued for retry; this unlinked account cannot receive a new VIP grant.';
    await interaction.editReply({ content: `🔓 Unlinked Roblox account **${existing.roblox_username}**.${suffix}` });
  }

  async function handleInteraction(interaction) {
    if (!interaction?.isChatInputCommand?.() || !['link', 'verify', 'unlink'].includes(interaction.commandName)) return false;
    if (interaction.guildId !== config.guildId || !interaction.guildId) {
      await interaction.reply({ content: '🐾 Run this command in the configured Pet Crackers Discord server.', flags: MessageFlags.Ephemeral });
      return true;
    }
    try {
      if (interaction.commandName === 'link') await link(interaction);
      else if (interaction.commandName === 'verify') await verify(interaction);
      else await unlink(interaction);
    } catch (error) {
      const messages = {
        VIP_SETUP_PENDING: 'VIP linking is not activated yet. Staff must configure the Roblox Open Cloud API key first; no verification code was created.',
        USERNAME_INVALID: 'Enter a valid Roblox username (3–20 letters, numbers, or underscores).',
        ROBLOX_API_UNAVAILABLE: 'Roblox could not verify that account right now. Please try again later; no link was created.',
        ROBLOX_USER_NOT_FOUND: 'That exact Roblox username could not be found.',
        ROBLOX_ALREADY_LINKED: 'That Roblox account is already linked to another Discord account.',
        ALREADY_LINKED: 'Your Discord account is already linked. Use `/unlink` before linking another Roblox account.',
        CODE_INVALID: 'That code is invalid or expired. Start again with `/link`.',
        PROFILE_CODE_MISSING: 'I could not verify the code in your visible Roblox profile bio. Roblox may hide the bio because of its privacy settings. No link was created; use a different official verification method or make the bio visible, then try again.',
      };
      const content = `🐾 ${messages[error?.code] || 'The VIP link could not be completed safely. Please try again later.'}`;
      if (interaction.deferred || interaction.replied) await interaction.editReply({ content });
      else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    }
    return true;
  }

  function desiredVip(discordId) {
    const row = database().prepare(`SELECT v.is_vip FROM roblox_links l
      LEFT JOIN vip_status v ON v.roblox_user_id=l.roblox_user_id WHERE l.discord_user_id=?`).get(discordId);
    return Boolean(row?.is_vip === 1);
  }

  async function finishOutbox(discordId, revision, errorCode = null) {
    const conn = database();
    if (!errorCode) conn.prepare('DELETE FROM vip_role_outbox WHERE discord_user_id=? AND revision=?').run(discordId, revision);
    else conn.prepare('UPDATE vip_role_outbox SET attempts=attempts+1, last_error=? WHERE discord_user_id=? AND revision=?').run(errorCode, discordId, revision);
  }

  async function syncRole(discordId) {
    if (!config.guildId || !config.vipRoleId || !snowflake(discordId)) return { status: 'disabled' };
    return serialize(`discord:${discordId}`, async () => {
      const conn = database();
      for (let pass = 0; pass < 5; pass++) {
        const outbox = conn.prepare('SELECT revision FROM vip_role_outbox WHERE discord_user_id=?').get(discordId);
        if (!outbox) return { status: 'complete' };
        const wanted = desiredVip(discordId);
        const guild = client?.guilds?.cache?.get(config.guildId);
        if (!guild || guild.id !== config.guildId) { await finishOutbox(discordId, outbox.revision, 'GUILD_UNAVAILABLE'); return { status: 'pending' }; }
        try {
          const role = await guild.roles.fetch(config.vipRoleId);
          if (!role || role.id !== config.vipRoleId || role.guild?.id !== config.guildId || role.managed) throw safeError('VIP_ROLE_INVALID');
          const me = await guild.members.fetchMe({ force: true });
          if (!me?.permissions?.has?.(P.ManageRoles)) throw safeError('MISSING_MANAGE_ROLES');
          if (!me.roles?.highest?.comparePositionTo || me.roles.highest.comparePositionTo(role) <= 0) throw safeError('VIP_ROLE_HIERARCHY');
          if (role.permissions?.has?.(P.Administrator) || role.permissions?.has?.(P.ManageRoles) ||
              role.permissions?.has?.(P.ManageGuild) || role.permissions?.has?.(P.ManageChannels) ||
              role.permissions?.has?.(P.BanMembers) || role.permissions?.has?.(P.KickMembers)) throw safeError('VIP_ROLE_PRIVILEGED');
          let member;
          try { member = await guild.members.fetch({ user: discordId, force: true }); }
          catch (error) {
            if (Number(error?.code) === 10007 || Number(error?.status) === 404) {
              await finishOutbox(discordId, outbox.revision);
              return { status: 'member-absent' };
            }
            throw safeError('MEMBER_FETCH_FAILED');
          }
          if (!member || member.user?.id !== discordId || member.guild?.id !== config.guildId) throw safeError('MEMBER_FETCH_FAILED');
          const hasRole = member.roles.cache.has(config.vipRoleId);
          if (hasRole !== wanted) {
            if (wanted) await member.roles.add(config.vipRoleId, 'Verified Pet Crackers Roblox VIP status');
            else await member.roles.remove(config.vipRoleId, 'Pet Crackers Roblox VIP status ended or account unlinked');
          }
          await finishOutbox(discordId, outbox.revision);
        } catch (error) {
          const known = ['VIP_ROLE_INVALID', 'MISSING_MANAGE_ROLES', 'VIP_ROLE_HIERARCHY', 'VIP_ROLE_PRIVILEGED', 'MEMBER_FETCH_FAILED'];
          await finishOutbox(discordId, outbox.revision, known.includes(error?.code) ? error.code : 'DISCORD_ROLE_SYNC_FAILED');
          return { status: 'pending' };
        }
      }
      return { status: 'pending' };
    });
  }

  function applyStatus(payload) {
    const conn = database();
    const hash = payloadHash(payload);
    const existingEvent = conn.prepare('SELECT * FROM vip_event_receipts WHERE event_id=?').get(payload.eventId);
    if (existingEvent) {
      if (existingEvent.roblox_user_id === payload.userId && existingEvent.payload_hash === hash) return { status: 'duplicate' };
      throw safeError('EVENT_REPLAY');
    }
    return withTransaction(conn, () => {
      const latest = conn.prepare('SELECT * FROM vip_status WHERE roblox_user_id=?').get(payload.userId);
      if (latest && payload.observedAt <= latest.observed_at) throw safeError('EVENT_STALE');
      const receivedAt = now();
      conn.prepare('DELETE FROM vip_event_receipts WHERE received_at<?').run(receivedAt - EVENT_RECEIPT_TTL_MS);
      conn.prepare(`INSERT INTO vip_status(roblox_user_id,is_vip,source,gamepass_id,universe_id,observed_at,event_id,received_at)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(roblox_user_id) DO UPDATE SET
        is_vip=excluded.is_vip, source=excluded.source, gamepass_id=excluded.gamepass_id,
        universe_id=excluded.universe_id, observed_at=excluded.observed_at,
        event_id=excluded.event_id, received_at=excluded.received_at`)
        .run(payload.userId, payload.isVip ? 1 : 0, payload.source, payload.gamepassId, payload.universeId, payload.observedAt, payload.eventId, receivedAt);
      conn.prepare('INSERT INTO vip_event_receipts(event_id,roblox_user_id,payload_hash,observed_at,received_at) VALUES(?,?,?,?,?)')
        .run(payload.eventId, payload.userId, hash, payload.observedAt, receivedAt);
      const link = conn.prepare('SELECT discord_user_id FROM roblox_links WHERE roblox_user_id=?').get(payload.userId);
      if (link) queueRoleSync(conn, link.discord_user_id, receivedAt);
      return { status: 'accepted', discordId: link?.discord_user_id || null };
    });
  }

  function respond(res, status, code) {
    const body = JSON.stringify(code ? { ok: status < 400, code } : { ok: status < 400 });
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  }

  function underRateLimit(key, limit) {
    const time = now();
    let row = rate.get(key);
    if (!row || row.until <= time) row = { count: 0, until: time + RATE_WINDOW_MS };
    row.count++;
    rate.set(key, row);
    if (rate.size > 4000) for (const [candidate, item] of rate) if (item.until <= time) rate.delete(candidate);
    return row.count <= limit;
  }

  async function handleHttp(req, res) {
    if (!acceptingRequests) { respond(res, 503, 'SHUTTING_DOWN'); return; }
    if (!config.syncEnabled || !secureSecretEqual(req.headers['x-api-key'], config.secret)) { respond(res, 401, 'UNAUTHORIZED'); return; }
    if ((req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() !== 'https') { respond(res, 400, 'HTTPS_REQUIRED'); return; }
    if (String(req.headers.host || '').toLowerCase() !== config.endpoint.host.toLowerCase()) { respond(res, 400, 'HOST_INVALID'); return; }
    let url;
    try { url = new URL(req.url, config.endpoint); } catch { respond(res, 400, 'REQUEST_INVALID'); return; }
    if (url.pathname !== '/roblox/vip-sync' || url.search || url.hash) { respond(res, 404, 'NOT_FOUND'); return; }
    if (req.method !== 'POST') { res.setHeader('allow', 'POST'); respond(res, 405, 'METHOD_NOT_ALLOWED'); return; }
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') { respond(res, 415, 'CONTENT_TYPE_INVALID'); return; }
    const remote = String(req.socket?.remoteAddress || 'unknown');
    if (!underRateLimit('ip:' + remote, RATE_LIMIT_PER_IP)) { respond(res, 429, 'RATE_LIMITED'); return; }
    let body;
    try { body = await readRequestBody(req); }
    catch (error) { respond(res, error?.code === 'BODY_TOO_LARGE' ? 413 : 400, error?.code || 'REQUEST_INVALID'); return; }
    let value;
    try { value = JSON.parse(body); } catch { respond(res, 400, 'JSON_INVALID'); return; }
    const payload = (() => { try { return normalizeVipPayload(value, config, now()); } catch (error) { respond(res, 422, error?.code || 'PAYLOAD_INVALID'); return null; } })();
    if (!payload) return;
    if (!underRateLimit('user:' + payload.userId, RATE_LIMIT_PER_ROBLOX_USER)) { respond(res, 429, 'RATE_LIMITED'); return; }
    let result;
    try { result = applyStatus(payload); }
    catch (error) {
      const stale = error?.code === 'EVENT_STALE';
      respond(res, stale ? 409 : 422, error?.code || 'STATUS_REJECTED');
      return;
    }
    if (result.discordId) void syncRole(result.discordId);
    respond(res, 200, result.status === 'duplicate' ? 'DUPLICATE' : 'ACCEPTED');
  }

  async function start() {
    if (stopped) return { status: 'stopped' };
    const conn = database();
    const configuredGuild = config.guildId && client?.guilds?.cache?.get(config.guildId);
    if (configuredGuild) {
      await registerCommands().catch(() => {});
    }
    if (config.syncEnabled && !server) {
      server = http.createServer((req, res) => { void handleHttp(req, res).catch(() => { if (!res.headersSent) respond(res, 500, 'INTERNAL_ERROR'); else res.destroy(); }); });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(config.port, '0.0.0.0', () => { server.removeListener('error', reject); resolve(); });
      }).catch(() => { server = null; throw safeError('HTTP_LISTEN_FAILED'); });
    }
    const pending = conn.prepare('SELECT discord_user_id FROM vip_role_outbox ORDER BY queued_at LIMIT 500').all();
    for (const row of pending) void syncRole(row.discord_user_id);
    if (!retryTimer) retryTimer = setInterval(() => {
      if (stopped) return;
      const rows = database().prepare('SELECT discord_user_id FROM vip_role_outbox ORDER BY queued_at LIMIT 100').all();
      for (const row of rows) void syncRole(row.discord_user_id);
    }, 30_000).unref();
    return { status: 'ready', httpEnabled: Boolean(server), commandCount: commandSpecs().length };
  }

  async function memberJoined(member) {
    if (!member || member.guild?.id !== config.guildId || !snowflake(member.id)) return { status: 'ignored' };
    const row = database().prepare(`SELECT 1 FROM roblox_links WHERE discord_user_id=?`).get(member.id);
    if (!row) return { status: 'ignored' };
    queueRoleSync(database(), member.id, now());
    return syncRole(member.id);
  }

  async function quiesce() {
    acceptingRequests = false;
    if (retryTimer) clearInterval(retryTimer);
    retryTimer = null;
    if (server && !ingressClose) {
      const current = server;
      ingressClose = new Promise(resolve => current.close(() => resolve())).catch(() => {});
    }
    if (ingressClose) await ingressClose;
    server = null;
  }

  async function stop() {
    stopped = true;
    await quiesce();
    if (db && !options.db) { try { db.close(); } catch { /* Shutdown remains best effort. */ } db = null; }
  }

  return Object.freeze({ config, start, quiesce, stop, handleInteraction, memberJoined,
    _database: database, _syncRole: syncRole, _applyStatus: applyStatus,
    _normalizeVipPayload: value => normalizeVipPayload(value, config, now()),
    _handleHttp: handleHttp, _resolveUsername: resolveUsername });
}

module.exports = {
  CODE_TTL_MS, MAX_BODY_BYTES, loadConfig, openVipDatabase, normalizeVipPayload,
  secureSecretEqual, createRobloxVipBridge,
};

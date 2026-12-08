'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Client, GuildEmoji, Collection, PermissionsBitField, PermissionFlagsBits: P } = require('../bot/node_modules/discord.js');
const manifest = require('../bot/emoji-manifest.json');
const { provisionEmojis, ASSET_ROOT } = require('../bot/emoji-import.cjs');
const { LAYOUT, LAYOUT_VERSION } = require('../bot/server-layout.cjs');

const GUILD_ID = '100000000000000001';
const OTHER_GUILD_ID = '100000000000000002';
const BOT_ID = '300000000000000001';
const OTHER_USER_ID = '300000000000000002';
const FAKE_TOKEN = 'test-only-discord-credential-never-sent-to-assets';
const assetsDir = path.resolve(__dirname, '../assets/emotes/pet-crackers-icons-1');
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

function makeGuild({ id = GUILD_ID, permissionBits = [P.CreateGuildExpressions] } = {}) {
  const cache = new Collection();
  const mutations = [];
  let nextId = 400000000000000000n;
  const me = { id: BOT_ID, permissions: new PermissionsBitField(permissionBits) };
  const guild = {
    id, available: true, name: 'Pet Crackers', premiumTier: 0, features: [],
    members: { me, fetchMe: async () => me },
    roles: { cache: new Collection() },
    fetchCount: 0,
  };
  const everyone = { id, guild, permissions: new PermissionsBitField() };
  const botRole = { id: '310000000000000001', guild, permissions: new PermissionsBitField(permissionBits) };
  me.guild = guild; me._roles = [botRole.id];
  Object.defineProperty(me, 'permissions', { get: () => new PermissionsBitField(everyone.permissions.bitfield | botRole.permissions.bitfield),
    set: value => { botRole.permissions = new PermissionsBitField(value); } });
  guild.roles.everyone = everyone;
  guild.roles.cache.set(id, everyone); guild.roles.cache.set(botRole.id, botRole);
  guild.roles.fetch = async () => new Collection(guild.roles.cache);
  function addExisting({ id: emojiId, name, authorId = BOT_ID, animated = false, managed = false }) {
    const emoji = {
      id: emojiId || (++nextId).toString(), guild, name, animated, managed, available: true,
      author: authorId ? { id: authorId } : null,
      roles: { cache: new Collection() },
      edit() { throw new Error('Emoji import must not edit existing emoji.'); },
      delete() { throw new Error('Emoji import must not delete existing emoji.'); },
    };
    cache.set(emoji.id, emoji);
    return emoji;
  }
  guild.emojis = {
    cache,
    async fetch() { guild.fetchCount++; return new Collection(cache); },
    async create(options) {
      await guild.beforeMutation?.();
      assert.match(options.attachment, /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/, 'Upload validated WebP bytes with their explicit media type, not a remote attachment URL.');
      const attachmentBytes = Buffer.from(options.attachment.slice('data:image/webp;base64,'.length), 'base64');
      assert.equal(options.roles, undefined, 'Import should not restrict who can use these emoji.');
      const expected = manifest.emojis.find(item => item.name === options.name);
      assert.ok(expected, 'Only the requested pack names may be created.');
      assert.equal(attachmentBytes.length, expected.bytes);
      assert.equal(sha256(attachmentBytes), expected.sha256);
      mutations.push({ method: 'create', name: options.name, sha256: expected.sha256 });
      if (guild.rateLimitOnce) {
        guild.rateLimitOnce = false;
        throw Object.assign(new Error('Simulated rate limit.'), { status: 429, retry_after: 60 });
      }
      const emoji = addExisting({ name: options.name });
      if (guild.loseResponseOnce) {
        guild.loseResponseOnce = false;
        throw Object.assign(new Error('Simulated lost response after successful creation.'), { code: 'ECONNRESET' });
      }
      return emoji;
    },
    edit() { throw new Error('Emoji import must not edit emoji.'); },
    delete() { throw new Error('Emoji import must not delete emoji.'); },
  };
  guild.mutations = mutations;
  guild.addExisting = addExisting;
  return guild;
}

function makeClient(guilds) {
  const client = { user: { id: BOT_ID }, token: FAKE_TOKEN, guilds: { cache: new Collection(guilds.map(guild => [guild.id, guild])) } };
  for (const guild of guilds) guild.client = client;
  return client;
}

async function environment(t, options = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pet-crackers-emojis-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const guild = makeGuild(options);
  const env = { dataDir, guild, client: makeClient([guild]), downloads: [] };
  env.fetchImpl = async (url, init = {}) => {
    const address = String(url);
    assert.ok(address.startsWith(ASSET_ROOT), 'The request must use the fixed pack origin.');
    const filename = address.slice(ASSET_ROOT.length);
    const expected = manifest.emojis.find(item => item.file === filename);
    assert.ok(expected, 'Only manifest-listed files may be downloaded.');
    assert.equal(init.redirect, 'error');
    const headers = Object.fromEntries(new Headers(init.headers || {}).entries());
    assert.equal(headers.authorization, undefined);
    assert.equal(headers.cookie, undefined);
    assert.equal(init.body, undefined);
    assert.equal(JSON.stringify({ address, headers }).includes(FAKE_TOKEN), false);
    env.downloads.push({ url: address, headers });
    let bytes = await fs.readFile(path.join(assetsDir, filename));
    if (env.corruptFile === filename) {
      bytes = Buffer.from(bytes);
      bytes[bytes.length - 1] ^= 1;
    }
    const response = new Response(bytes, {
      status: 200,
      headers: { 'content-type': 'image/webp', 'content-length': String(bytes.length) },
    });
    Object.defineProperty(response, 'url', { value: address });
    return response;
  };
  if (options.withLayout !== false) await saveLayoutBinding(env, guild.id);
  return env;
}

function run(env) { return provisionEmojis(env.client, { dataDir: env.dataDir, fetchImpl: env.fetchImpl, waitMs: 0 }); }
function readState(env) { return fs.readFile(path.join(env.dataDir, 'emoji-import.json'), 'utf8').then(JSON.parse); }
async function saveLayoutBinding(env, guildId) {
  await fs.writeFile(path.join(env.dataDir, 'server-layout.json'), JSON.stringify({
    schema: 1, guildId, categoryIds: {}, channelIds: {}, completedVersion: null,
  }));
}

test('imports exactly the 25 validated icons and binds the guild before any create request', async t => {
  const previousToken = process.env.DISCORD_BOT_TOKEN;
  process.env.DISCORD_BOT_TOKEN = FAKE_TOKEN;
  t.after(() => {
    if (previousToken === undefined) delete process.env.DISCORD_BOT_TOKEN;
    else process.env.DISCORD_BOT_TOKEN = previousToken;
  });
  const env = await environment(t);
  let bindingChecks = 0;
  env.guild.beforeMutation = async () => {
    assert.equal((await readState(env)).guildId, GUILD_ID);
    bindingChecks++;
  };
  const result = await run(env);
  assert.equal(result.status, 'complete');
  assert.equal(result.imported, 25);
  assert.equal(env.guild.emojis.cache.size, 25);
  assert.equal(env.guild.mutations.length, 25);
  assert.equal(bindingChecks, 25);
  assert.deepEqual([...env.guild.emojis.cache.values()].map(item => item.name).sort(), manifest.emojis.map(item => item.name).sort());
  assert.equal(env.downloads.length, 25);
  const saved = await readState(env);
  assert.equal(saved.completedVersion, manifest.version);
  assert.equal(Object.keys(saved.items).length, 25);
  const status = JSON.parse(await fs.readFile(path.join(env.dataDir, 'emoji-import-status.json'), 'utf8'));
  assert.equal(status.status, 'complete');
  assert.equal(status.imported, 25);
});

test('a completed import does not duplicate emoji or recreate an emoji the user later removes', async t => {
  const env = await environment(t);
  assert.equal((await run(env)).status, 'complete');
  const first = env.guild.emojis.cache.first();
  env.guild.emojis.cache.delete(first.id);
  const creates = env.guild.mutations.length;
  const downloads = env.downloads.length;
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.mutations.length, creates);
  assert.equal(env.downloads.length, downloads);
  assert.equal(env.guild.emojis.cache.size, 24);
});

test('a lost create response is recovered from the bot-owned name without duplicating that emoji', async t => {
  const env = await environment(t);
  env.guild.loseResponseOnce = true;
  assert.equal((await run(env)).status, 'pending');
  assert.equal(env.guild.emojis.cache.size, 1);
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.mutations.length, 25);
  assert.equal(env.guild.emojis.cache.size, 25);
  assert.equal(new Set([...env.guild.emojis.cache.values()].map(item => item.name)).size, 25);
});

test('uses the saved layout guild even when the bot belongs to more than one guild', async t => {
  const env = await environment(t);
  const other = makeGuild({ id: OTHER_GUILD_ID });
  env.client = makeClient([other, env.guild]);
  await saveLayoutBinding(env, GUILD_ID);
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.mutations.length, 25);
  assert.equal(other.mutations.length, 0);
});

test('missing layout binding and Manage Expressions without Create Expressions make no mutations', async t => {
  const env = await environment(t, { withLayout: false });
  const other = makeGuild({ id: OTHER_GUILD_ID });
  env.client = makeClient([env.guild, other]);
  assert.equal((await run(env)).code, 'LAYOUT_PENDING');
  assert.equal(env.guild.mutations.length + other.mutations.length, 0);
  await assert.rejects(fs.stat(path.join(env.dataDir, 'emoji-import.json')), { code: 'ENOENT' });
  env.client = makeClient([env.guild]);
  await saveLayoutBinding(env, GUILD_ID);
  env.guild.members.me.permissions = new PermissionsBitField([P.ManageGuildExpressions]);
  assert.equal((await run(env)).code, 'MISSING_PERMISSIONS');
  assert.equal(env.guild.mutations.length, 0);
  assert.equal(env.downloads.length, 0);
});

test('corrupt saved state and conflicting guild bindings do not silently select another guild', async t => {
  const env = await environment(t, { permissionBits: [] });
  assert.equal((await run(env)).status, 'pending');
  const existing = await fs.readFile(path.join(env.dataDir, 'emoji-import.json'), 'utf8');
  await saveLayoutBinding(env, OTHER_GUILD_ID);
  assert.equal((await run(env)).code, 'GUILD_BINDING_CONFLICT');
  assert.equal(await fs.readFile(path.join(env.dataDir, 'emoji-import.json'), 'utf8'), existing);
  await fs.rm(path.join(env.dataDir, 'server-layout.json'));
  await fs.writeFile(path.join(env.dataDir, 'emoji-import.json'), '{broken');
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.equal(await fs.readFile(path.join(env.dataDir, 'emoji-import.json'), 'utf8'), '{broken');
  assert.equal(env.guild.mutations.length, 0);
});

test('a present JSON null in either saved file is invalid and cannot discard the existing guild binding', async t => {
  for (const invalidName of ['emoji-import.json', 'server-layout.json']) {
    const env = await environment(t);
    const otherName = invalidName === 'emoji-import.json' ? 'server-layout.json' : 'emoji-import.json';
    const binding = otherName === 'server-layout.json' ? {
      schema: 1, guildId: OTHER_GUILD_ID, categoryIds: {}, channelIds: {}, completedVersion: null,
    } : {
      schema: 1, guildId: OTHER_GUILD_ID, version: manifest.version, items: {}, completedVersion: null,
    };
    const originalBinding = JSON.stringify(binding);
    await fs.writeFile(path.join(env.dataDir, otherName), originalBinding);
    await fs.writeFile(path.join(env.dataDir, invalidName), 'null');
    const result = await run(env);
    assert.equal(result.status, 'pending');
    assert.equal(result.code, 'STATE_INVALID');
    assert.equal(env.guild.mutations.length, 0);
    assert.equal(env.downloads.length, 0);
    assert.equal(await fs.readFile(path.join(env.dataDir, invalidName), 'utf8'), 'null');
    assert.equal(await fs.readFile(path.join(env.dataDir, otherName), 'utf8'), originalBinding);
  }
});

test('a renamed saved emoji cannot be recovered as a second entry with the same ID', async t => {
  const env = await environment(t);
  const [first, second] = manifest.emojis;
  const renamed = env.guild.addExisting({ name: second.name });
  const saved = JSON.stringify({
    schema: 1, guildId: GUILD_ID, version: manifest.version,
    items: { [first.name]: { id: renamed.id, sha256: first.sha256 } }, completedVersion: null,
  });
  await fs.writeFile(path.join(env.dataDir, 'emoji-import.json'), saved);
  const result = await run(env);
  assert.equal(result.status, 'pending');
  assert.equal(result.code, 'EMOJI_NAME_CONFLICT');
  assert.equal(env.guild.mutations.length, 0);
  assert.equal(env.downloads.length, 0);
  assert.equal(env.guild.emojis.cache.size, 1);
  assert.equal(renamed.name, second.name);
  assert.equal(await fs.readFile(path.join(env.dataDir, 'emoji-import.json'), 'utf8'), saved);
});

test('an unrelated same-name emoji is preserved and blocks the pack before any uploads', async t => {
  const env = await environment(t);
  const existing = env.guild.addExisting({ name: manifest.emojis[0].name, authorId: OTHER_USER_ID });
  const result = await run(env);
  assert.equal(result.status, 'pending');
  assert.equal(result.code, 'EMOJI_NAME_CONFLICT');
  assert.equal(env.guild.emojis.cache.get(existing.id), existing);
  assert.equal(env.guild.emojis.cache.size, 1);
  assert.equal(env.guild.mutations.length, 0);
  assert.equal(env.downloads.length, 0);
});

test('insufficient free slots preserve all existing emoji and cause no partial uploads', async t => {
  const env = await environment(t);
  for (let index = 0; index < 26; index++) env.guild.addExisting({ name: 'existing_' + index, authorId: OTHER_USER_ID });
  const result = await run(env);
  assert.equal(result.status, 'pending');
  assert.equal(result.code, 'EMOJI_CAPACITY');
  assert.equal(env.guild.emojis.cache.size, 26);
  assert.equal(env.guild.mutations.length, 0);
  assert.equal(env.downloads.length, 0);
});

test('animated emoji use a separate slot pool from this static icon pack', async t => {
  const env = await environment(t);
  for (let index = 0; index < 20; index++) env.guild.addExisting({ name: 'static_' + index, authorId: OTHER_USER_ID });
  for (let index = 0; index < 40; index++) env.guild.addExisting({ name: 'animated_' + index, authorId: OTHER_USER_ID, animated: true });
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.mutations.length, 25);
  assert.equal([...env.guild.emojis.cache.values()].filter(item => !item.animated).length, 45);
  assert.equal([...env.guild.emojis.cache.values()].filter(item => item.animated).length, 40);
});

test('a corrupt final asset prevents every create request, including otherwise valid earlier assets', async t => {
  const env = await environment(t);
  env.corruptFile = manifest.emojis.at(-1).file;
  const result = await run(env);
  assert.equal(result.status, 'pending');
  assert.equal(result.code, 'ASSET_INVALID');
  assert.equal(env.guild.mutations.length, 0);
  assert.equal(env.guild.emojis.cache.size, 0);
});

test('a rejected rate-limited create ends the attempt without a loop of further uploads', async t => {
  const env = await environment(t);
  env.guild.rateLimitOnce = true;
  const result = await run(env);
  assert.equal(result.status, 'pending');
  assert.equal(result.code, 'EMOJI_RATE_LIMITED');
  assert.equal(env.guild.mutations.length, 1);
  assert.equal(env.guild.emojis.cache.size, 0);
  assert.equal((await readState(env)).pendingCreate, null);
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.emojis.cache.size, 25);
});

test('an unknown absent emoji POST is never repeated and a late appearance resumes the remaining pack', async t => {
  const env = await environment(t); const create = env.guild.emojis.create;
  let attempts = 0; let requested;
  env.guild.emojis.create = async options => {
    if (++attempts === 1) { requested = options; throw Object.assign(new Error('Unknown outcome'), { code: 'ECONNRESET' }); }
    return create(options);
  };
  assert.equal((await run(env)).status, 'pending');
  assert.equal((await readState(env)).pendingCreate, manifest.emojis[0].name);
  assert.equal((await run(env)).code, 'EMOJI_CREATE_UNCERTAIN');
  assert.equal(attempts, 1);
  const late = env.guild.addExisting({ name: requested.name });
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await readState(env)).items[requested.name].id, late.id);
  assert.equal((await readState(env)).pendingCreate, null);
  assert.equal(attempts, 25);
  assert.equal(env.guild.emojis.cache.size, 25);
});

test('an emoji name collision introduced during asset download stops uploads without changing the foreign emoji', async t => {
  const env = await environment(t); const download = env.fetchImpl; let added;
  env.fetchImpl = async (...args) => {
    const response = await download(...args);
    added ||= env.guild.addExisting({ name: manifest.emojis[0].name, authorId: OTHER_USER_ID });
    return response;
  };
  assert.equal((await run(env)).code, 'EMOJI_NAME_CONFLICT');
  assert.equal(env.guild.mutations.length, 0);
  assert.equal(env.guild.emojis.cache.size, 1);
  assert.equal(env.guild.emojis.cache.get(added.id), added);
});

test('malformed emoji-create responses never bind unrelated IDs or allow another blind upload', async t => {
  for (const invalid of ['wrong-name', 'foreign-guild', 'foreign-author', 'duplicate-id', 'missing-fields']) {
    const env = await environment(t);
    const existing = env.guild.addExisting({ name: 'unrelated', authorId: OTHER_USER_ID });
    let attempts = 0;
    env.guild.emojis.create = async options => {
      attempts++;
      const value = { id: '400000000000000099', guild: env.guild, name: options.name, author: { id: BOT_ID },
        managed: false, animated: false, roles: { cache: new Collection() } };
      if (invalid === 'wrong-name') value.name = 'other_name';
      if (invalid === 'foreign-guild') value.guild = { id: OTHER_GUILD_ID };
      if (invalid === 'foreign-author') value.author.id = OTHER_USER_ID;
      if (invalid === 'duplicate-id') value.id = existing.id;
      return invalid === 'missing-fields' ? { id: value.id } : value;
    };
    assert.equal((await run(env)).code, 'EMOJI_STATE_UNCERTAIN', invalid);
    assert.equal(Object.keys((await readState(env)).items).length, 0, invalid);
    assert.equal((await run(env)).code, 'EMOJI_CREATE_UNCERTAIN', invalid);
    assert.equal(attempts, 1, invalid);
  }
});

test('an emoji import waits for a real layout binding without blocking a fresh setup', async t => {
  const env = await environment(t, { withLayout: false });
  assert.equal((await run(env)).code, 'LAYOUT_PENDING');
  await assert.rejects(fs.stat(path.join(env.dataDir, 'emoji-import.json')), { code: 'ENOENT' });
  assert.equal(env.downloads.length, 0);
  await saveLayoutBinding(env, GUILD_ID);
  assert.equal((await run(env)).status, 'complete');
});

test('actual SDK emoji provenance and nullable optional fields remain compatible with pack creation', async t => {
  const env = await environment(t); const client = new Client({ intents: [] });
  client.user = client.users._add({ id: BOT_ID, bot: true, username: 'Pet Crackers', discriminator: '0', avatar: null });
  client.guilds.cache.set(GUILD_ID, env.guild); env.client = client; env.guild.client = client;
  const create = env.guild.emojis.create;
  env.guild.emojis.create = async options => {
    const original = await create(options);
    const emoji = new GuildEmoji(client, { id: original.id, name: original.name,
      user: { id: BOT_ID, bot: true, username: 'Pet Crackers', discriminator: '0', avatar: null }, roles: [] }, env.guild);
    assert.equal(emoji.managed, null); assert.equal(emoji.available, null); assert.equal(emoji.animated, null);
    env.guild.emojis.cache.set(emoji.id, emoji); return emoji;
  };
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.emojis.cache.size, 25);
  assert.ok([...env.guild.emojis.cache.values()].every(emoji => emoji instanceof GuildEmoji && emoji.author.id === BOT_ID));
});

test('malformed authoritative emoji lists cannot authorize uploads or partial false bindings', async t => {
  for (const invalid of ['null', 'bad-entry', 'wrong-key', 'foreign-guild']) {
    const env = await environment(t);
    const emoji = env.guild.addExisting({ name: manifest.emojis[0].name });
    if (invalid === 'foreign-guild') emoji.guild = { id: OTHER_GUILD_ID };
    env.guild.emojis.fetch = async () => invalid === 'null' ? null
      : new Collection([[invalid === 'wrong-key' ? '400000000000000099' : emoji.id, invalid === 'bad-entry' ? null : emoji]]);
    assert.equal((await run(env)).code, 'EMOJI_STATE_UNCERTAIN', invalid);
    assert.equal(env.guild.mutations.length, 0, invalid);
    assert.equal(env.downloads.length, 0, invalid);
    assert.deepEqual((await readState(env)).items, {}, invalid);
  }
});

test('concurrent icon starts serialize and server failures retain their uncertain create intent', async t => {
  const env = await environment(t);
  const results = await Promise.all([run(env), run(env)]);
  assert.ok(results.every(result => result.status === 'complete'));
  assert.equal(env.guild.mutations.length, 25); assert.equal(env.downloads.length, 25);
  const failed = await environment(t); let attempts = 0;
  failed.guild.emojis.create = async () => { attempts++; throw Object.assign(new Error('Server failure'), { status: 503 }); };
  assert.equal((await run(failed)).status, 'pending');
  assert.equal((await run(failed)).code, 'EMOJI_CREATE_UNCERTAIN');
  assert.equal(attempts, 1);
});

test('damaged pending emoji-create evidence is preserved without downloads or writes', async t => {
  for (const invalid of ['unknown-name', 'already-bound', 'completed-pending']) {
    const env = await environment(t);
    const state = { schema: 1, guildId: GUILD_ID, version: manifest.version, items: {}, completedVersion: null,
      pendingCreate: manifest.emojis[0].name };
    if (invalid === 'unknown-name') state.pendingCreate = 'not_an_icon';
    if (invalid === 'already-bound') state.items[manifest.emojis[0].name] = { id: '400000000000000001', sha256: manifest.emojis[0].sha256 };
    if (invalid === 'completed-pending') {
      state.completedVersion = manifest.version;
      for (const [index, spec] of manifest.emojis.entries()) state.items[spec.name] = { id: (400000000000000001n + BigInt(index)).toString(), sha256: spec.sha256 };
    }
    const bytes = JSON.stringify(state); const file = path.join(env.dataDir, 'emoji-import.json');
    await fs.writeFile(file, bytes);
    assert.equal((await run(env)).code, 'STATE_INVALID', invalid);
    assert.equal(await fs.readFile(file, 'utf8'), bytes, invalid);
    assert.equal(env.downloads.length, 0, invalid); assert.equal(env.guild.mutations.length, 0, invalid);
  }
});

test('invalid pending layout creation cannot authorize a new icon import', async t => {
  for (const invalid of ['unknown-kind', 'unknown-category', 'category-parent', 'category-bound',
    'unknown-channel', 'missing-parent', 'wrong-parent', 'channel-bound', 'completed-pending', 'array', 'string']) {
    const env = await environment(t);
    const layout = { schema: 1, guildId: GUILD_ID, categoryIds: {}, channelIds: {}, completedVersion: null,
      pendingCreate: { kind: 'category', key: 'start', parentId: null } };
    if (invalid === 'unknown-kind') layout.pendingCreate.kind = 'not-a-valid-kind';
    if (invalid === 'unknown-category') layout.pendingCreate.key = 'unknown';
    if (invalid === 'category-parent') layout.pendingCreate.parentId = '200000000000000001';
    if (invalid === 'category-bound') layout.categoryIds.start = '200000000000000001';
    if (['unknown-channel', 'missing-parent', 'wrong-parent', 'channel-bound'].includes(invalid)) {
      layout.pendingCreate = { kind: 'channel', key: 'welcome', parentId: '200000000000000001' };
      if (invalid !== 'missing-parent') layout.categoryIds.start = '200000000000000001';
      if (invalid === 'unknown-channel') layout.pendingCreate.key = 'unknown';
      if (invalid === 'wrong-parent') layout.pendingCreate.parentId = '200000000000000002';
      if (invalid === 'channel-bound') layout.channelIds.welcome = '200000000000000002';
    }
    if (invalid === 'completed-pending') {
      let id = 200000000000000000n;
      for (const category of LAYOUT) {
        layout.categoryIds[category.key] = (++id).toString();
        for (const channel of category.channels) layout.channelIds[channel.key] = (++id).toString();
      }
      layout.completedVersion = LAYOUT_VERSION;
    }
    if (invalid === 'array') layout.pendingCreate = [];
    if (invalid === 'string') layout.pendingCreate = 'start';
    const filename = path.join(env.dataDir, 'server-layout.json'); const bytes = JSON.stringify(layout);
    await fs.writeFile(filename, bytes);
    assert.equal((await run(env)).code, 'STATE_INVALID', invalid);
    assert.equal(await fs.readFile(filename, 'utf8'), bytes, invalid);
    await assert.rejects(fs.stat(path.join(env.dataDir, 'emoji-import.json')), { code: 'ENOENT' });
    assert.equal(env.guild.mutations.length, 0, invalid); assert.equal(env.downloads.length, 0, invalid);
  }
});

test('valid pending layout creation retains its guild binding while independent icon setup proceeds', async t => {
  for (const kind of ['category', 'channel']) {
    const env = await environment(t);
    const layout = { schema: 1, guildId: GUILD_ID, categoryIds: {}, channelIds: {}, completedVersion: null,
      pendingCreate: { kind, key: kind === 'category' ? 'start' : 'welcome', parentId: kind === 'category' ? null : '200000000000000001' } };
    if (kind === 'channel') layout.categoryIds.start = '200000000000000001';
    const filename = path.join(env.dataDir, 'server-layout.json'); const bytes = JSON.stringify(layout);
    await fs.writeFile(filename, bytes);
    assert.equal((await run(env)).status, 'complete', kind);
    assert.equal(await fs.readFile(filename, 'utf8'), bytes, kind);
    assert.equal(env.guild.mutations.length, 25, kind);
  }
});

test('actual SDK creator permission revocation during downloads stops the first upload after a fresh role read', async t => {
  const env = await environment(t); const client = new Client({ intents: [] }); const botRoleId = '310000000000000001';
  client.user = client.users._add({ id: BOT_ID, bot: true, username: 'Pet Crackers', discriminator: '0', avatar: null });
  let allowed = true;
  const roles = () => [{ id: GUILD_ID, name: '@everyone', permissions: '0', position: 0, managed: false },
    { id: botRoleId, name: 'Bot', permissions: allowed ? String(P.CreateGuildExpressions) : '0', position: 1, managed: true }];
  const guild = client.guilds._add({ id: GUILD_ID, name: 'Pet Crackers', owner_id: OTHER_USER_ID,
    roles: roles(), channels: [], emojis: [], features: [], members: [], unavailable: false, premium_tier: 0,
    verification_level: 0, explicit_content_filter: 0, default_message_notifications: 0 });
  const requested = [];
  client.rest.get = async route => {
    requested.push(route);
    if (route === '/guilds/' + GUILD_ID + '/roles') return roles();
    if (route === '/guilds/' + GUILD_ID + '/members/' + BOT_ID) return {
      user: { id: BOT_ID, bot: true, username: 'Pet Crackers', discriminator: '0', avatar: null },
      roles: [botRoleId], joined_at: '2026-01-01T00:00:00Z', deaf: false, mute: false,
    };
    if (route === '/guilds/' + GUILD_ID + '/emojis') return [];
    assert.fail('Unexpected read: ' + route);
  };
  client.rest.post = async () => assert.fail('Revoked creator permission must stop the upload.');
  const fetchImpl = env.fetchImpl;
  env.fetchImpl = async (...args) => {
    const response = await fetchImpl(...args);
    if (env.downloads.length === 25) allowed = false;
    return response;
  };
  env.guild = guild; env.client = client;
  assert.equal((await run(env)).code, 'MISSING_PERMISSIONS');
  assert.equal(env.downloads.length, 25);
  assert.equal(requested.filter(route => route.endsWith('/roles')).length, 2);
  assert.equal(guild.roles.cache.get(botRoleId).permissions.has(P.CreateGuildExpressions), false);
  assert.deepEqual((await readState(env)).items, {});
  assert.equal((await readState(env)).pendingCreate, null);
});

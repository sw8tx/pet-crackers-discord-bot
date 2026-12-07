'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Collection, PermissionsBitField, PermissionFlagsBits: P } = require('../bot/node_modules/discord.js');
const manifest = require('../bot/emoji-manifest.json');
const { provisionEmojis, ASSET_ROOT } = require('../bot/emoji-import.cjs');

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
  function addExisting({ id: emojiId, name, authorId = BOT_ID, animated = false, managed = false }) {
    const emoji = {
      id: emojiId || (++nextId).toString(), name, animated, managed, available: true,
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

test('multiple unbound guilds and Manage Expressions without Create Expressions make no mutations', async t => {
  const env = await environment(t);
  const other = makeGuild({ id: OTHER_GUILD_ID });
  env.client = makeClient([env.guild, other]);
  assert.equal((await run(env)).code, 'GUILD_SELECTION_REQUIRED');
  assert.equal(env.guild.mutations.length + other.mutations.length, 0);
  env.client = makeClient([env.guild]);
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
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {
  Client, Collection, ChannelType, ComponentType, MessageFlags, MessagePayload, ModalBuilder,
  ModalSubmitFields, PermissionsBitField, PermissionFlagsBits: P, createComponentBuilder,
} = require('../bot/node_modules/discord.js');
const { provisionGameCodes, handleGameCodeInteraction, parseDays } = require('../bot/game-codes.cjs');
const {
  CODE_IDS: IDS, buildGameCodePanel, buildGameCodeModal, buildGameCodeCard,
  buildGameCodeGuide, buildActiveGameCodes, buildGameCodeStatus, buildGameCodeHistory,
} = require('../bot/game-code-content.cjs');

const GUILD_ID = '100000000000000001';
const OTHER_GUILD_ID = '100000000000000002';
const CHANNEL_ID = '200000000000000001';
const OTHER_CHANNEL_ID = '200000000000000002';
const BOT_ID = '300000000000000001';
const USER_ID = '300000000000000002';
const OTHER_USER_ID = '300000000000000003';
const ADMIN_ID = '300000000000000004';
const clone = value => JSON.parse(JSON.stringify(value));

function messageText(payload) {
  let result = payload.content || '';
  function walk(value) {
    result += '\n' + (value.content || '');
    for (const child of value.components || []) walk(child);
    if (value.accessory) walk(value.accessory);
  }
  for (const component of payload.components || []) walk(component);
  return result;
}
function validateV2(payload) {
  assert.ok(Number(payload.flags) & MessageFlags.IsComponentsV2);
  assert.equal(payload.content, undefined);
  assert.equal(payload.embeds, undefined);
  assert.deepEqual(payload.allowedMentions.parse, []);
  assert.ok(messageText(payload).length < 4050);
  assert.ok(payload.components.every(component => component.type !== ComponentType.Container));
  for (const component of payload.components) createComponentBuilder(component).toJSON();
}
function guild(id = GUILD_ID) {
  const everyone = { id, permissions: new PermissionsBitField([P.ViewChannel, P.SendMessages, P.ReadMessageHistory]) };
  const me = { id: BOT_ID, permissions: new PermissionsBitField([P.ViewChannel, P.SendMessages, P.ReadMessageHistory]) };
  const value = {
    id, available: true, ownerId: ADMIN_ID, mutations: [],
    roles: { everyone }, members: { me, fetchMe: async () => me },
    channels: { cache: new Collection() },
  };
  everyone.guild = value;
  value.administrators = new Set([ADMIN_ID, OTHER_USER_ID]);
  value.authorityReads = [];
  value.fetch = async () => { value.ioGuard?.(); value.authorityReads.push('guild'); if (value.authorityError) throw value.authorityError; return value; };
  value.roles.fetch = async () => {
    value.ioGuard?.(); value.authorityReads.push('roles'); if (value.authorityError) throw value.authorityError;
    return new Collection([[id, everyone]]);
  };
  value.members.fetch = async request => {
    value.ioGuard?.(); value.authorityReads.push('member'); if (value.authorityError) throw value.authorityError;
    assert.equal(request.force, true); assert.equal(request.cache, false);
    await value.beforeAuthorityMember?.(request.user);
    return { id: request.user, guild: value, user: { id: request.user, bot: false },
      permissions: new PermissionsBitField(value.administrators.has(request.user) ? P.Administrator : 0n) };
  };
  let nextMessage = 400000000000000000n;
  value.addChannel = channelId => {
    const messages = new Collection();
    const channel = {
      id: channelId, guildId: id, guild: value, type: ChannelType.GuildText,
      viewable: true, flags: { bitfield: 0n },
      permissionsFor(subject) { return subject?.id === BOT_ID ? me.permissions : everyone.permissions; },
      messages: { cache: messages },
    };
    channel.addMessage = (payload, authorId = BOT_ID) => {
      const message = {
        id: (++nextMessage).toString(), channelId, guildId: id, author: { id: authorId, bot: authorId === BOT_ID },
        webhookId: null, nonce: payload.nonce, components: clone(payload.components || []),
        async edit(edit) {
          value.ioGuard?.();
          validateV2(edit);
          await value.beforeEdit?.(message, edit);
          value.mutations.push({ action: 'edit', channelId, messageId: message.id, payload: edit });
          if (value.rejectEditOnce) { const error = value.rejectEditOnce; value.rejectEditOnce = null; throw error; }
          message.components = clone(edit.components);
          if (value.loseEditResponseOnce) {
            value.loseEditResponseOnce = false;
            throw Object.assign(new Error('Lost edit response'), { code: 'ECONNRESET' });
          }
          return message;
        },
      };
      messages.set(message.id, message);
      return message;
    };
    channel.messages.fetch = async options => {
      value.ioGuard?.();
      if (value.fetchError) throw value.fetchError;
      const messageId = typeof options === 'string' ? options : options?.message;
      if (messageId) {
        await value.beforeFetchMessage?.(messageId);
        if (value.nullFetchOnce) { value.nullFetchOnce = false; return null; }
        if (!messages.has(messageId)) throw Object.assign(new Error('Unknown Message'), { code: 10008, status: 404 });
        return messages.get(messageId);
      }
      const rows = [...messages.values()].filter(message => !options?.before || BigInt(message.id) < BigInt(options.before));
      rows.sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1);
      return new Collection(rows.slice(0, options?.limit || 100).map(message => [message.id, message]));
    };
    channel.send = async payload => {
      value.ioGuard?.();
      validateV2(payload);
      assert.equal(payload.enforceNonce, true);
      assert.match(payload.nonce, /^[a-f0-9]{24}$/);
      await value.beforeSend?.(payload);
      value.mutations.push({ action: 'send', channelId, payload });
      if (value.rejectSendOnce) { const error = value.rejectSendOnce; value.rejectSendOnce = null; throw error; }
      if (value.absentSendOnce) { value.absentSendOnce = false; throw Object.assign(new Error('Unknown outcome'), { code: 'ECONNRESET' }); }
      const message = channel.addMessage(payload);
      if (value.loseSendResponseOnce) {
        value.loseSendResponseOnce = false;
        throw Object.assign(new Error('Lost send response'), { code: 'ECONNRESET' });
      }
      return message;
    };
    value.channels.cache.set(channelId, channel);
    return channel;
  };
  value.channels.fetch = async channelId => { value.ioGuard?.(); return value.channels.cache.get(channelId) || null; };
  value.channels.create = async () => { throw new Error('Game Codes must never create a channel.'); };
  value.channel = value.addChannel(CHANNEL_ID);
  value.addChannel(OTHER_CHANNEL_ID);
  return value;
}
async function environment(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pet-crackers-game-codes-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const primary = guild();
  const other = guild(OTHER_GUILD_ID);
  const client = { user: { id: BOT_ID }, guilds: { cache: new Collection([[GUILD_ID, primary], [OTHER_GUILD_ID, other]]) } };
  const env = { dataDir, guild: primary, other, client, time: Date.now(), nextInteraction: 500000000000000000n };
  await fs.writeFile(path.join(dataDir, 'server-layout.json'), JSON.stringify({ schema: 1, guildId: GUILD_ID,
    categoryIds: {}, channelIds: { codes: CHANNEL_ID }, completedVersion: null }));
  return env;
}
const options = env => ({ dataDir: env.dataDir, now: () => env.time });
const run = env => provisionGameCodes(env.client, options(env));
const handle = (env, interaction) => handleGameCodeInteraction(interaction, options(env));
const readIndex = env => fs.readFile(path.join(env.dataDir, 'game-codes.json'), 'utf8').then(JSON.parse);
const readRecord = (env, nonce) => fs.readFile(path.join(env.dataDir, 'game-codes', 'items', nonce + '.json'), 'utf8').then(JSON.parse);
const sends = env => env.guild.mutations.filter(item => item.action === 'send');
const edits = env => env.guild.mutations.filter(item => item.action === 'edit');
function interaction(env, customId, changes = {}) {
  const calls = [];
  return {
    id: (++env.nextInteraction).toString(), client: env.client, guildId: GUILD_ID, guild: env.guild,
    channelId: CHANNEL_ID, channel: env.guild.channel, user: { id: USER_ID, bot: false },
    memberPermissions: new PermissionsBitField(), message: env.guild.channel.messages.cache.first(),
    customId, calls, deferred: false, replied: false,
    isButton: () => true, isModalSubmit: () => false, isStringSelectMenu: () => false, isFromMessage: () => true,
    async showModal(modal) {
      assert.equal(this.deferred || this.replied, false);
      calls.push({ action: 'modal', payload: modal.toJSON() }); this.replied = true;
    },
    async deferReply(payload) {
      assert.ok(Number(payload.flags) & MessageFlags.Ephemeral);
      calls.push({ action: 'defer', payload }); this.deferred = true;
    },
    async reply(payload) {
      assert.ok(Number(payload.flags) & MessageFlags.Ephemeral);
      calls.push({ action: 'reply', payload }); this.replied = true;
    },
    async editReply(payload) {
      assert.equal(this.deferred, true);
      assert.equal(Number(payload.flags || 0) & MessageFlags.Ephemeral, 0);
      calls.push({ action: 'reply', payload }); this.replied = true;
      const message = Number(this.message?.flags) & MessageFlags.Ephemeral ? this.message : {
        id: (++env.nextInteraction).toString(), guildId: GUILD_ID, channelId: CHANNEL_ID,
        author: { id: BOT_ID, bot: true }, webhookId: null,
        flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
        interactionMetadata: { id: this.id, user: { id: this.user.id }, interactedMessageId: this.message.id },
      };
      message.components = clone(payload.components); this.replyMessage = message; return message;
    },
    async deferUpdate() { calls.push({ action: 'deferUpdate' }); this.deferred = true; },
    async followUp(payload) {
      assert.ok(Number(payload.flags) & MessageFlags.Ephemeral);
      calls.push({ action: 'reply', payload }); this.replied = true;
    },
    ...changes,
  };
}
async function prepared(t) {
  const env = await environment(t);
  assert.equal((await run(env)).status, 'complete');
  return env;
}
const admin = { user: { id: ADMIN_ID, bot: false }, memberPermissions: new PermissionsBitField(P.Administrator) };
async function openForm(env, changes = {}) {
  const event = interaction(env, IDS.add, { ...admin, ...changes });
  assert.equal(await handle(env, event), true);
  assert.equal(event.calls[0]?.action, 'modal');
  return event.calls[0].payload.custom_id.slice(IDS.addForm.length);
}
function submit(env, nonce, changes = {}) {
  const values = { code: 'Launch_Code', reward: 'A team-listed starter reward.', days: '1', ...changes.values };
  const fields = new ModalSubmitFields(Object.entries(values).map(([customId, value]) => ({
    type: ComponentType.Label, component: { type: ComponentType.TextInput, customId, value },
  })));
  return interaction(env, IDS.addForm + nonce, { ...admin, isButton: () => false, isModalSubmit: () => true, fields, ...changes });
}
async function publish(env, values = {}, changes = {}) {
  const nonce = await openForm(env, changes);
  const event = submit(env, nonce, { values, ...changes });
  await handle(env, event);
  return readRecord(env, nonce);
}
function cardAction(env, record, action, changes = {}) {
  return interaction(env, IDS[action] + record.nonce, {
    message: env.guild.channel.messages.cache.get(record.messageId), ...changes,
  });
}
function responseText(event) { return event.calls.filter(call => call.action === 'reply').map(call => messageText(call.payload)).join('\n'); }
function navigate(env, previous, action, changes = {}) {
  const message = clone(previous.replyMessage);
  const customId = message.components.flatMap(component => component.components || [])
    .find(component => component.custom_id?.endsWith(':' + action)).custom_id;
  return interaction(env, customId, { message, isButton: () => action !== 'filter',
    isStringSelectMenu: () => action === 'filter', ...changes });
}

test('an indexed listed code absent from its active queue fails closed without silently missing its expiry', async t => {
  for (const legacy of [false, true]) {
    const env = await prepared(t); const record = await publish(env);
    const index = await readIndex(env); delete index.active[record.nonce];
    if (legacy) delete index.records[record.nonce].queued;
    const filename = path.join(env.dataDir, 'game-codes.json'); const bytes = JSON.stringify(index);
    await fs.writeFile(filename, bytes); const before = env.guild.mutations.length;
    env.time = record.expiresAt + 1;
    assert.equal((await run(env)).code, 'STATE_INVALID');
    assert.equal(await fs.readFile(filename, 'utf8'), bytes);
    assert.equal((await readRecord(env, record.nonce)).status, 'listed');
    assert.equal(env.guild.mutations.length, before);
  }
});

test('legacy code and orphan checks share a bounded batch and retain progress while new publication waits', async t => {
  const env = await prepared(t); const archived = [];
  for (let i = 0; i < 30; i++) {
    const record = await publish(env, { code: 'Archived_' + i });
    await withdraw(env, record); archived.push(record.nonce);
  }
  const due = await publish(env, { code: 'Accepted_Deadline', days: '1' }); env.time = due.expiresAt + 1;
  const filename = path.join(env.dataDir, 'game-codes.json'); const index = await readIndex(env);
  for (const id of archived) delete index.records[id].queued;
  for (const id of archived.slice(0, 10)) delete index.records[id];
  await fs.writeFile(filename, JSON.stringify(index));
  const form = await openForm(env); const blocked = submit(env, form, { values: { code: 'Next_Code' } }); await handle(env, blocked);
  assert.match(responseText(blocked), /being checked after an update/);
  assert.equal((await readIndex(env)).records[form], undefined);
  const first = await run(env);
  assert.equal(first.status, 'pending'); assert.equal(first.code, 'INTEGRITY_CHECK_PENDING'); assert.equal(first.integrityRemaining, 5);
  const partiallyChecked = await readIndex(env);
  assert.equal(archived.filter(id => partiallyChecked.records[id]?.queued === false).length, 25);
  assert.equal((await readRecord(env, due.nonce)).status, 'expired', 'Accepted expiries continue while legacy archives are being checked.');
  assert.equal(partiallyChecked.records[due.nonce].queued, false);
  env.client = { ...env.client };
  const second = await run(env); assert.equal(second.status, 'complete'); assert.equal(second.integrityRemaining, 0);
  await handle(env, submit(env, form, { values: { code: 'Next_Code' } }));
  assert.equal((await readIndex(env)).records[form].queued, true);
  for (const id of archived) assert.equal((await readRecord(env, id)).status, 'withdrawn');
});

test('an accepted code orphan can finish while unrelated legacy records still await checking', async t => {
  const env = await prepared(t); const old = await publish(env, { code: 'Prior_Code' }); await withdraw(env, old);
  const form = await openForm(env); const filename = path.join(env.dataDir, 'game-codes.json');
  const rename = fs.rename; let failed = false;
  const mock = t.mock.method(fs, 'rename', async (from, to) => {
    if (to === filename && !failed) { failed = true; throw Object.assign(new Error('Lost index write'), { code: 'EIO' }); }
    return rename(from, to);
  });
  await handle(env, submit(env, form)); mock.mock.restore();
  assert.equal(failed, true); assert.equal((await readIndex(env)).records[form], undefined);
  assert.equal((await readRecord(env, form)).messageId, null);
  const index = await readIndex(env); delete index.records[old.nonce].queued;
  await fs.writeFile(filename, JSON.stringify(index));
  const before = sends(env).length; await handle(env, submit(env, form));
  assert.equal((await readIndex(env)).records[form].queued, true);
  assert.equal((await readIndex(env)).records[old.nonce].queued, undefined);
  assert.equal(sends(env).length, before + 1);
});

test('code integrity failures preserve the index, duplicate-key evidence and an existing panel without reset', async t => {
  for (const change of ['missing', 'corrupt', 'queued-null', 'wrong-key', 'duplicate-key', 'unexpected-file', 'missing-index']) {
    const env = await prepared(t); const record = await publish(env); await withdraw(env, record);
    const indexFile = path.join(env.dataDir, 'game-codes.json'); const index = await readIndex(env);
    delete index.records[record.nonce].queued;
    if (change === 'queued-null') index.records[record.nonce].queued = null;
    if (change === 'wrong-key') index.records[record.nonce].codeKey = 'ANOTHER_CODE';
    if (change === 'duplicate-key') index.records['f'.repeat(24)] = { ...index.records[record.nonce] };
    const bytes = JSON.stringify(index); await fs.writeFile(indexFile, bytes);
    const file = path.join(env.dataDir, 'game-codes', 'items', record.nonce + '.json');
    if (change === 'missing' || change === 'missing-index') await fs.unlink(file);
    if (change === 'corrupt') await fs.writeFile(file, '{broken');
    if (change === 'unexpected-file') await fs.writeFile(path.join(env.dataDir, 'game-codes', 'items', 'broken-record.json'), '{}');
    if (change === 'missing-index') await fs.unlink(indexFile);
    const before = env.guild.mutations.length;
    assert.equal((await run(env)).code, 'STATE_INVALID', change);
    if (change === 'missing-index') await assert.rejects(fs.access(indexFile), { code: 'ENOENT' });
    else assert.equal(await fs.readFile(indexFile, 'utf8'), bytes, change);
    assert.equal(env.guild.mutations.length, before, change);
  }
});

test('a code terminal write concurrent with its local integrity read neither deadlocks nor looks corrupt', { timeout: 5000 }, async t => {
  const env = await prepared(t); const record = await publish(env); const form = await withdrawForm(env, record);
  const filename = path.join(env.dataDir, 'game-codes', 'items', record.nonce + '.json');
  const indexFile = path.join(env.dataDir, 'game-codes.json'); const index = await readIndex(env);
  delete index.records[record.nonce].queued; await fs.writeFile(indexFile, JSON.stringify(index));
  const open = fs.open; const rename = fs.rename;
  let paused = false; let replacing = false; let resume; let entered; let atRename; let closed;
  let oldSnapshot; let durableEdits = 0;
  const gate = new Promise(resolve => { resume = resolve; });
  const reading = new Promise(resolve => { entered = resolve; });
  const writing = new Promise(resolve => { atRename = resolve; });
  const readClosed = new Promise(resolve => { closed = resolve; });
  t.mock.method(fs, 'open', async (file, ...args) => {
    const handle = await open(file, ...args);
    if (file === filename && !paused) {
      paused = true; const read = handle.readFile.bind(handle); const close = handle.close.bind(handle);
      handle.readFile = async (...readArgs) => {
        entered(); await gate;
        const source = await read(...readArgs); oldSnapshot = JSON.parse(source); return source;
      };
      handle.close = async () => { await close(); closed(); };
    }
    return handle;
  });
  t.mock.method(fs, 'rename', async (source, destination, ...args) => {
    if (destination === filename && !replacing) {
      replacing = true;
      assert.equal(JSON.parse(await fs.readFile(source, 'utf8')).status, 'withdrawn');
      // Windows may reject replacing an open destination. Signal the local
      // writer, then let the old read close before the actual atomic replace.
      atRename(); await readClosed;
    }
    return rename(source, destination, ...args);
  });
  env.guild.beforeEdit = async message => {
    if (message.id !== record.messageId) return;
    assert.equal((await readRecord(env, record.nonce)).status, 'withdrawn'); durableEdits++;
  };
  const audit = run(env); await reading;
  const closing = handle(env, withdrawal(env, record, form));
  try { await writing; } finally { resume(); }
  const [result] = await Promise.all([audit, closing]);
  assert.equal(result.status, 'complete');
  assert.equal(oldSnapshot.status, 'listed'); assert.ok(durableEdits > 0);
  const final = await readRecord(env, record.nonce);
  assert.equal(final.status, 'withdrawn'); assert.equal(final.code, 'Launch_Code');
  const current = await readIndex(env);
  assert.equal(current.active[record.nonce], undefined); assert.equal(current.records[record.nonce].queued, false);
});

test('a bad code body aborts the whole local audit batch after a valid orphan without rewriting either record', async t => {
  const env = await prepared(t); const first = await publish(env, { code: 'First_Code' }); await withdraw(env, first);
  const second = await publish(env, { code: 'Second_Code' }); await withdraw(env, second);
  const filename = path.join(env.dataDir, 'game-codes.json'); const index = await readIndex(env);
  delete index.records[first.nonce]; delete index.records[second.nonce].queued;
  const bytes = JSON.stringify(index); await fs.writeFile(filename, bytes);
  const firstFile = path.join(env.dataDir, 'game-codes', 'items', first.nonce + '.json');
  const firstBytes = await fs.readFile(firstFile, 'utf8');
  await fs.writeFile(path.join(env.dataDir, 'game-codes', 'items', second.nonce + '.json'), '{broken');
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.equal(await fs.readFile(filename, 'utf8'), bytes);
  assert.equal(await fs.readFile(firstFile, 'utf8'), firstBytes);
});

const DAY = 86400_000;
async function withdrawForm(env, record, changes = {}) {
  const event = cardAction(env, record, 'withdraw', { ...admin, ...changes });
  await handle(env, event);
  assert.equal(event.calls[0]?.action, 'modal');
  return event.calls[0].payload.custom_id;
}
function withdrawal(env, record, customId, changes = {}) {
  const fields = new ModalSubmitFields([{ type: ComponentType.Label,
    component: { type: ComponentType.TextInput, customId: 'reason', value: changes.reason ?? 'The team has retired this listing.' } }]);
  return interaction(env, customId, { ...admin, message: env.guild.channel.messages.cache.get(record.messageId),
    isButton: () => false, isModalSubmit: () => true, fields, ...changes });
}
async function withdraw(env, record, changes = {}) {
  const id = await withdrawForm(env, record, changes);
  const event = withdrawal(env, record, id, changes);
  await handle(env, event);
  return event;
}
test('real SDK emits bounded flat V2 cards, key artwork and native publish/withdraw Label modals', () => {
  const id = 'a'.repeat(24);
  const record = { nonce: id, guildId: GUILD_ID, channelId: CHANNEL_ID, messageId: '400000000000000001', hostId: ADMIN_ID,
    code: 'A'.repeat(40), reward: '@everyone **[]**'.repeat(16), createdAt: Date.now(), expiresAt: Date.now() + DAY,
    status: 'listed', withdrawReason: '@everyone '.repeat(24) };
  for (const payload of [buildGameCodePanel(), buildGameCodeGuide(), buildGameCodeStatus('Saved.', record),
    buildGameCodeCard({ code: record }), buildGameCodeCard({ code: { ...record, status: 'expired' } }),
    buildGameCodeCard({ code: { ...record, status: 'withdrawn' } }), buildActiveGameCodes(Array(25).fill(record))]) validateV2(payload);
  const custom = buildGameCodePanel({ emojiIds: { pc_key: '600000000000000001' } });
  assert.match(JSON.stringify(custom), /600000000000000001/);
  const banner = custom.components.find(component => component.type === ComponentType.MediaGallery);
  assert.equal(banner.items.length, 1);
  assert.equal(banner.items[0].media.url,
    'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-red-2/codes.webp');
  for (const kind of ['add', 'withdraw']) {
    const modal = buildGameCodeModal({ nonce: id, recordNonce: 'b'.repeat(24), kind }).toJSON();
    assert.ok(modal.custom_id.length <= 100);
    assert.equal(modal.components.length, kind === 'add' ? 3 : 1);
    assert.ok(modal.components.every(component => component.type === ComponentType.Label));
    assert.deepEqual(new ModalBuilder(modal).toJSON(), modal);
  }
  const payload = buildGameCodeCard({ code: record });
  const rest = MessagePayload.create({ client: new Client({ intents: [] }) }, payload).resolveBody().body;
  assert.ok(rest.flags & MessageFlags.IsComponentsV2);
  assert.equal(rest.embeds, undefined);
  assert.doesNotMatch(messageText(payload), /@everyone/);
  assert.match(messageText(payload), /redemption is not verified or guaranteed/);
});

test('optional expiry is strictly blank or an integer from one to 365 days', () => {
  assert.equal(parseDays(''), null); assert.equal(parseDays('  '), null);
  assert.equal(parseDays('1'), 1); assert.equal(parseDays('365'), 365);
  for (const value of ['0', '366', '-1', '1d', '1.5', '01', 'NaN', '9999', null, 2]) assert.throws(() => parseDays(value));
});

test('the saved codes channel gets one idempotent hub and no invented initial code', async t => {
  const env = await prepared(t);
  const panel = env.guild.channel.messages.cache.first();
  assert.match(messageText(panel), /No codes published yet/);
  assert.equal(sends(env).length, 1);
  assert.deepEqual((await readIndex(env)).records, {});
  assert.equal((await run(env)).status, 'complete');
  assert.equal(sends(env).length, 1); assert.equal(edits(env).length, 0);
  assert.equal(env.other.mutations.length, 0);
  assert.ok(env.guild.mutations.every(item => item.channelId === CHANNEL_ID));
});

test('publishing is administrator-only, source bound, and opening its modal needs no Discord I/O', async t => {
  const env = await prepared(t);
  const denied = interaction(env, IDS.add);
  await handle(env, denied); assert.match(responseText(denied), /Only server administrators/);
  for (const changes of [{ channelId: OTHER_CHANNEL_ID }, { guildId: OTHER_GUILD_ID },
    { message: { ...env.guild.channel.messages.cache.first(), id: '499999999999999999' } }]) {
    const event = interaction(env, IDS.add, { ...admin, ...changes });
    await handle(env, event); assert.equal(event.calls.some(call => call.action === 'modal'), false);
  }
  env.guild.ioGuard = () => { throw new Error('Opening a modal must remain local-only.'); };
  await openForm(env);
  assert.equal(sends(env).length, 1);
});

test('creation ACK precedes I/O and preserves the exact code with a separate case-insensitive key before sending', async t => {
  const env = await prepared(t);
  const id = await openForm(env);
  const event = submit(env, id, { values: { code: 'Happy_Pets-1', reward: 'Starter reward', days: '2' } });
  env.guild.ioGuard = () => assert.equal(event.deferred, true);
  env.guild.beforeSend = async payload => {
    if (payload.nonce !== id) return;
    const record = await readRecord(env, id);
    assert.equal(record.code, 'Happy_Pets-1'); assert.equal(record.codeKey, 'HAPPY_PETS-1'); assert.equal(record.messageAttempted, true);
    assert.equal((await readIndex(env)).active[id], true);
  };
  await handle(env, event);
  const record = await readRecord(env, id);
  assert.equal(record.expiresAt, env.time + 2 * DAY);
  assert.equal(record.hostId, ADMIN_ID); assert.equal(record.createdInteractionId, event.id);
  assert.equal(record.status, 'listed'); assert.ok(record.messageId);
  assert.equal(event.calls[0].action, 'defer');
  assert.match(messageText(env.guild.channel.messages.cache.get(record.messageId)), /`Happy_Pets-1`/);
  assert.equal((await readIndex(env)).records[id].codeKey, 'HAPPY_PETS-1');
  assert.match(messageText(env.guild.channel.messages.cache.first()), /1 active code/);
  assert.doesNotMatch(responseText(event), /verified in.game|awarded|redeemed successfully/);
});

test('code, reward and duration constraints reject malformed submissions without public posts', async t => {
  const env = await prepared(t);
  const invalid = [{ code: '' }, { code: 'has space' }, { code: 'pét' }, { code: '`BAD`' }, { code: 'x'.repeat(41) },
    { reward: '' }, { reward: '\u0001' }, { reward: 'x'.repeat(251) }, { days: '366' }, { days: '0' }, { days: '-1' }];
  for (const values of invalid) {
    const id = await openForm(env); const event = submit(env, id, { values }); await handle(env, event);
    assert.match(responseText(event), /invalid, expired or already used/);
  }
  assert.equal(sends(env).length, 1); assert.equal(Object.keys((await readIndex(env)).records).length, 0);
  const record = await publish(env, { days: '', code: '_PET-1_' });
  assert.equal(record.expiresAt, null);
  assert.match(messageText(env.guild.channel.messages.cache.get(record.messageId)), /No expiry announced/);
});

test('forms bind actor, source, guild, channel, expiry and current administrator permission', async t => {
  const env = await prepared(t);
  for (const changes of [{ user: { id: OTHER_USER_ID, bot: false } }, { guildId: OTHER_GUILD_ID },
    { channelId: OTHER_CHANNEL_ID }, { message: { ...env.guild.channel.messages.cache.first(), id: '499999999999999999' } }]) {
    const id = await openForm(env); const event = submit(env, id, changes); await handle(env, event);
    assert.equal(Object.keys((await readIndex(env)).records).length, 0);
  }
  const id = await openForm(env); env.time += 15 * 60_000;
  await handle(env, submit(env, id)); assert.equal(Object.keys((await readIndex(env)).records).length, 0);
  const staff = { user: { id: OTHER_USER_ID, bot: false }, memberPermissions: new PermissionsBitField(P.Administrator) };
  const revoked = await openForm(env, staff);
  const event = submit(env, revoked, { ...staff, memberPermissions: new PermissionsBitField() });
  await handle(env, event); assert.match(responseText(event), /Only server administrators/);
});

test('concurrent case-insensitive duplicates and replayed forms publish exactly one card', async t => {
  const env = await prepared(t);
  const otherAdmin = { user: { id: OTHER_USER_ID, bot: false }, memberPermissions: new PermissionsBitField(P.Administrator) };
  const first = await openForm(env); const second = await openForm(env, otherAdmin);
  const one = submit(env, first, { values: { code: 'Pet_Launch' } });
  const two = submit(env, second, { ...otherAdmin, values: { code: 'pET_lAUNCH' } });
  await Promise.all([handle(env, one), handle(env, two)]);
  const index = await readIndex(env);
  assert.equal(Object.keys(index.records).length, 1); assert.equal(sends(env).length, 2);
  assert.ok([responseText(one), responseText(two)].some(text => /already been saved/.test(text)));
  await handle(env, submit(env, first, { values: { code: 'Pet_Launch' } }));
  await handle(env, submit(env, second, { ...otherAdmin, values: { code: 'pET_lAUNCH' } }));
  assert.equal(sends(env).length, 2); assert.equal(Object.keys((await readIndex(env)).records).length, 1);
});

test('a delayed older hub snapshot cannot overwrite the count after another code is published', async t => {
  const env = await prepared(t);
  const firstId = await openForm(env);
  const first = submit(env, firstId, { values: { code: 'FIRST_CODE' } });
  const filename = path.join(env.dataDir, 'game-codes', 'items', firstId + '.json');
  let release; const gate = new Promise(resolve => { release = resolve; });
  let paused; const ready = new Promise(resolve => { paused = resolve; });
  let held = false;
  const originalRead = fs.readFile;
  fs.readFile = async (...args) => {
    if (!held && first.replied && String(args[0]) === filename) {
      held = true; paused(); await gate;
    }
    return originalRead(...args);
  };
  try {
    const pendingFirst = handle(env, first);
    await ready;
    const second = submit(env, await openForm(env), { values: { code: 'SECOND_CODE' } });
    const originalReply = second.editReply;
    let published; const committed = new Promise(resolve => { published = resolve; });
    second.editReply = async function (payload) { await originalReply.call(this, payload); published(); };
    const pendingSecond = handle(env, second);
    await committed;
    assert.equal(Object.keys((await readIndex(env)).active).length, 2);
    // Before the fix the second refresh could finish while the first snapshot
    // was still paused. A serialized refresh waits for the gate instead.
    let timer;
    await Promise.race([pendingSecond, new Promise(resolve => { timer = setTimeout(resolve, 250); })]);
    clearTimeout(timer); release();
    await Promise.all([pendingFirst, pendingSecond]);
    assert.match(messageText(env.guild.channel.messages.cache.first()), /2 active codes listed/);
  } finally { release(); fs.readFile = originalRead; }
});

test('twenty-five active listings are bounded; withdrawing releases a slot while retained duplicates stay blocked', async t => {
  const env = await prepared(t); let first;
  for (let i = 0; i < 25; i++) { const record = await publish(env, { code: 'PET_' + i, days: '' }); first ||= record; }
  const excess = submit(env, await openForm(env), { values: { code: 'TOO_MANY' } });
  await handle(env, excess); assert.match(responseText(excess), /Twenty-five codes/);
  assert.equal(Object.keys((await readIndex(env)).active).length, 25);
  await withdraw(env, first);
  const duplicate = submit(env, await openForm(env), { values: { code: first.code.toLowerCase() } });
  await handle(env, duplicate); assert.match(responseText(duplicate), /already been saved/);
  await publish(env, { code: 'NEXT_CODE' });
  assert.equal(Object.keys((await readIndex(env)).active).length, 25);
});

test('the thousand retained-code limit prevents another publication without deleting history', async t => {
  const env = await prepared(t);
  const index = await readIndex(env);
  for (let i = 0; i < 1000; i++) index.records[i.toString(16).padStart(24, '0')] = {
    codeKey: 'HISTORY_' + i, hostId: ADMIN_ID, createdAt: env.time, expiresAt: null,
  };
  await fs.writeFile(path.join(env.dataDir, 'game-codes.json'), JSON.stringify(index));
  const event = submit(env, await openForm(env), { values: { code: 'LIMIT_REACHED' } });
  await handle(env, event); assert.match(responseText(event), /retained-code limit/);
  assert.equal(Object.keys((await readIndex(env)).records).length, 1000); assert.equal(sends(env).length, 1);
});

test('lost successful card POST is recovered once, while an unknown absent POST is never blindly repeated', async t => {
  const env = await prepared(t);
  env.guild.loseSendResponseOnce = true;
  const record = await publish(env, { code: 'RECOVER_ME' });
  assert.equal(record.messageId, null); assert.equal(record.messageAttempted, true);
  assert.equal((await run(env)).status, 'complete');
  assert.ok((await readRecord(env, record.nonce)).messageId); assert.equal(sends(env).length, 2);
  env.guild.absentSendOnce = true;
  const missing = await publish(env, { code: 'UNKNOWN_POST' });
  const count = sends(env).length;
  assert.equal((await run(env)).code, 'MESSAGE_CREATE_UNCERTAIN');
  assert.equal((await run(env)).code, 'MESSAGE_CREATE_UNCERTAIN');
  assert.equal(sends(env).length, count); assert.equal((await readRecord(env, missing.nonce)).messageId, null);
});

test('definite send rejection retries safely and fresh card creation does not scan unrelated old history', async t => {
  const env = await prepared(t);
  for (let i = 0; i < 1001; i++) env.guild.channel.addMessage({ components: [] }, USER_ID);
  env.guild.rejectSendOnce = Object.assign(new Error('Forbidden'), { status: 403, code: 50013 });
  const record = await publish(env, { code: 'RETRY_KNOWN_REJECTION' });
  assert.equal(record.messageAttempted, false);
  assert.equal((await run(env)).status, 'complete');
  assert.ok((await readRecord(env, record.nonce)).messageId);
  assert.equal(sends(env).length, 3);
});

test('expiry is durable before editing and a lost edit never resurrects the listing', async t => {
  const env = await prepared(t);
  const record = await publish(env, { code: 'ENDS_TOMORROW' });
  env.time = record.expiresAt;
  env.guild.beforeEdit = async message => {
    if (message.id !== record.messageId) return;
    assert.equal((await readRecord(env, record.nonce)).status, 'expired');
  };
  env.guild.loseEditResponseOnce = true;
  await run(env);
  const expired = await readRecord(env, record.nonce);
  assert.equal(expired.status, 'expired'); assert.equal(expired.finalizedAt, record.expiresAt);
  assert.equal((await readIndex(env)).active[record.nonce], true);
  await run(env);
  assert.equal((await readIndex(env)).active[record.nonce], undefined);
  assert.equal(sends(env).length, 2);
  assert.match(messageText(env.guild.channel.messages.cache.get(record.messageId)), /Expired/);
  env.time -= DAY;
  await run(env); assert.equal((await readRecord(env, record.nonce)).status, 'expired');
});

test('unpublished codes that expire before a known rejected send are never posted late', async t => {
  const env = await prepared(t);
  env.guild.rejectSendOnce = Object.assign(new Error('Forbidden'), { status: 403 });
  const record = await publish(env, { code: 'EXPIRED_BEFORE_POST' });
  env.time = record.expiresAt;
  await run(env);
  const saved = await readRecord(env, record.nonce);
  assert.equal(saved.status, 'expired'); assert.equal(saved.messageId, null);
  assert.equal((await readIndex(env)).active[record.nonce], undefined);
  assert.equal(sends(env).length, 2);
});

test('manual hub deletion does not prevent independent code expiry or recreate the hub', async t => {
  const env = await prepared(t); const panelId = env.guild.channel.messages.cache.first().id;
  const record = await publish(env, { code: 'INDEPENDENT_EXPIRY' });
  env.guild.channel.messages.cache.delete(panelId); env.time = record.expiresAt;
  const result = await run(env);
  assert.equal(result.code, 'MESSAGE_UNAVAILABLE');
  assert.equal((await readRecord(env, record.nonce)).status, 'expired');
  assert.match(messageText(env.guild.channel.messages.cache.get(record.messageId)), /Expired/);
  assert.equal(sends(env).length, 2);
});

test('deleted cards release their slot without reposting, while a null fetch is only uncertain', async t => {
  const env = await prepared(t);
  const record = await publish(env, { code: 'REMOVED_BY_STAFF', days: '' });
  env.guild.nullFetchOnce = true; await run(env);
  assert.equal((await readRecord(env, record.nonce)).unavailable, false);
  env.guild.channel.messages.cache.delete(record.messageId);
  await run(env); await run(env);
  assert.equal((await readRecord(env, record.nonce)).unavailable, true);
  assert.equal((await readIndex(env)).active[record.nonce], undefined);
  assert.equal(sends(env).length, 2);
});

test('withdrawal uses an administrator reason modal, persists its closure once and recovers a lost edit', async t => {
  const env = await prepared(t); const record = await publish(env);
  const denied = cardAction(env, record, 'withdraw'); await handle(env, denied);
  assert.match(responseText(denied), /Only server administrators/);
  const modalId = await withdrawForm(env, record);
  const event = withdrawal(env, record, modalId, { reason: 'Reward changed; @everyone check the next listing.' });
  env.guild.loseEditResponseOnce = true; await handle(env, event);
  const saved = await readRecord(env, record.nonce);
  assert.equal(saved.status, 'withdrawn'); assert.equal(saved.finalInteractionId, event.id);
  assert.equal((await readIndex(env)).active[record.nonce], true);
  await run(env);
  assert.equal((await readIndex(env)).active[record.nonce], undefined);
  const card = env.guild.channel.messages.cache.get(record.messageId);
  assert.match(messageText(card), /Withdrawal reason/); assert.doesNotMatch(messageText(card), /@everyone/);
  await handle(env, withdrawal(env, record, modalId, { reason: 'Replayed reason' }));
  assert.equal((await readRecord(env, record.nonce)).withdrawReason, saved.withdrawReason);
  assert.equal(sends(env).length, 2);
});

test('withdrawal validates reason limits, actor and exact saved source before changing a code', async t => {
  const env = await prepared(t); const record = await publish(env);
  for (const changes of [{ reason: '' }, { reason: 'x'.repeat(251) }, { user: { id: OTHER_USER_ID, bot: false } },
    { message: { ...env.guild.channel.messages.cache.get(record.messageId), id: '499999999999999999' } }, { channelId: OTHER_CHANNEL_ID }]) {
    const id = await withdrawForm(env, record); await handle(env, withdrawal(env, record, id, changes));
    assert.equal((await readRecord(env, record.nonce)).status, 'listed');
  }
  const id = await withdrawForm(env, record); env.time += 15 * 60_000;
  await handle(env, withdrawal(env, record, id)); assert.equal((await readRecord(env, record.nonce)).status, 'listed');
});

test('withdrawal queues mutation order before slow ACKs; later submissions cannot change the first reason', async t => {
  const env = await prepared(t); const record = await publish(env);
  const otherAdmin = { user: { id: OTHER_USER_ID, bot: false }, memberPermissions: new PermissionsBitField(P.Administrator) };
  const firstId = await withdrawForm(env, record); const secondId = await withdrawForm(env, record, otherAdmin);
  let release; const wait = new Promise(resolve => { release = resolve; });
  const first = withdrawal(env, record, firstId, { reason: 'First approved reason', async deferReply(payload) {
    this.calls.push({ action: 'defer', payload }); await wait; this.deferred = true;
  } });
  const second = withdrawal(env, record, secondId, { ...otherAdmin, reason: 'Later reason' });
  const pending = handle(env, first); const later = handle(env, second);
  assert.equal(second.calls[0]?.action, 'defer'); release();
  await Promise.all([pending, later]);
  assert.equal((await readRecord(env, record.nonce)).withdrawReason, 'First approved reason');
});

test('Active Codes and Redeem Guide answer privately with no redemption claim or invented game link', async t => {
  const env = await prepared(t);
  const record = await publish(env, { code: 'PUBLIC_LISTING', days: '' });
  for (const id of [IDS.active, IDS.help]) {
    const event = interaction(env, id); env.guild.ioGuard = () => assert.equal(event.deferred, true);
    await handle(env, event); validateV2(event.calls.find(call => call.action === 'reply').payload);
    assert.equal(event.calls[0].action, 'defer');
    assert.doesNotMatch(responseText(event), /roblox\.com|successfully redeemed|items awarded/);
    if (id === IDS.active) assert.match(responseText(event), /PUBLIC_LISTING/);
    else assert.match(responseText(event), /redeem|Redeem/);
  }
  env.guild.ioGuard = null;
  await withdraw(env, record);
  const empty = interaction(env, IDS.active); await handle(env, empty);
  assert.doesNotMatch(responseText(empty), /PUBLIC_LISTING/);
});

test('a saved orphan creation is indexed before retries, and retained files forbid resetting a missing index', async t => {
  const env = await prepared(t); const record = await publish(env, { code: 'ORPHAN_RECOVERY' });
  const index = await readIndex(env); delete index.records[record.nonce]; delete index.active[record.nonce];
  await fs.writeFile(path.join(env.dataDir, 'game-codes.json'), JSON.stringify(index));
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await readIndex(env)).records[record.nonce].codeKey, record.codeKey); assert.equal(sends(env).length, 2);
  await fs.unlink(path.join(env.dataDir, 'game-codes.json'));
  assert.equal((await run(env)).code, 'STATE_INVALID'); assert.equal(sends(env).length, 2);
});

test('corrupt, cross-server and privately restricted setup never resets records or posts elsewhere', async t => {
  for (const mode of ['corrupt', 'guild', 'private']) {
    const env = await prepared(t); const record = await publish(env);
    if (mode === 'corrupt') await fs.writeFile(path.join(env.dataDir, 'game-codes.json'), '{broken');
    else if (mode === 'guild') {
      const state = await readIndex(env); state.guildId = OTHER_GUILD_ID;
      await fs.writeFile(path.join(env.dataDir, 'game-codes.json'), JSON.stringify(state));
    } else env.guild.roles.everyone.permissions = new PermissionsBitField();
    assert.equal((await run(env)).status, 'pending');
    assert.equal(sends(env).length, 2); assert.equal((await readRecord(env, record.nonce)).code, record.code);
  }
});

test('periodic work processes at most five records and rotates until all overdue codes are expired', async t => {
  const env = await prepared(t);
  for (let i = 0; i < 8; i++) await publish(env, { code: 'BOUNDED_' + i });
  env.time += DAY;
  assert.equal((await run(env)).completed, 5);
  assert.equal(Object.keys((await readIndex(env)).active).length, 3);
  assert.equal((await run(env)).completed, 3);
  assert.equal(Object.keys((await readIndex(env)).active).length, 0);
});

test('failed or uncertain initial acknowledgements never publish, withdraw or attempt a second response', async t => {
  const env = await prepared(t);
  const formId = await openForm(env);
  const fail = flag => async function (payload) {
    this.calls.push({ action: 'defer', payload }); this.deferred = flag;
    throw new Error('Unknown ACK outcome');
  };
  for (const flag of [false, true]) {
    const event = submit(env, formId, { deferReply: fail(flag) }); await handle(env, event);
    assert.equal(event.calls.length, 1); assert.equal(Object.keys((await readIndex(env)).records).length, 0);
  }
  const record = await publish(env); const id = await withdrawForm(env, record);
  for (const flag of [false, true]) {
    const rejected = withdrawal(env, record, id, { deferReply: fail(flag) }); await handle(env, rejected);
    assert.equal(rejected.calls.length, 1); assert.equal((await readRecord(env, record.nonce)).status, 'listed');
  }
});

test('uncertain add and withdrawal modal responses never attempt a second initial acknowledgement', async t => {
  const env = await prepared(t);
  const record = await publish(env);
  for (const flag of [false, true]) {
    const fail = async function (modal) {
      this.calls.push({ action: 'modal', payload: modal.toJSON() }); this.replied = flag;
      throw new Error('Unknown modal outcome');
    };
    for (const event of [interaction(env, IDS.add, { ...admin, showModal: fail }),
      cardAction(env, record, 'withdraw', { ...admin, showModal: fail })]) {
      await handle(env, event); assert.equal(event.calls.length, 1);
      assert.equal((await readRecord(env, record.nonce)).status, 'listed');
    }
  }
  assert.equal(sends(env).length, 2);
});

test('the private code archive paginates exact original code case without mutating listings', async t => {
  const env = await prepared(t);
  const records = [];
  for (let index = 0; index < 6; index++) {
    const record = await publish(env, { code: 'Retired_Code_' + index, reward: 'Archived reward ' + index });
    await withdraw(env, record, { reason: 'Official listing retired ' + index });
    records.push(await readRecord(env, record.nonce));
    env.time += 1000;
  }
  const originalIndex = await readIndex(env);
  const mutations = env.guild.mutations.length;
  const opened = interaction(env, IDS.active);
  await handle(env, opened);
  assert.match(responseText(opened), /No active codes are published/);
  const archive = navigate(env, opened, 'filter', { values: ['archive'] });
  await handle(env, archive);
  assert.match(responseText(archive), /Page 1 of 2 · 6 results/);
  assert.match(responseText(archive), /`Retired_Code_5`/);
  assert.match(responseText(archive), /Withdrawn/);
  assert.match(responseText(archive), /Official listing retired 5/);
  assert.equal(responseText(archive).includes('RETIRED_CODE_5'), false);
  validateV2(archive.calls.at(-1).payload);
  const next = navigate(env, archive, 'next');
  await handle(env, next);
  assert.match(responseText(next), /Page 2 of 2 · 6 results/);
  assert.match(responseText(next), /`Retired_Code_0`/);
  assert.equal(next.replyMessage.id, opened.replyMessage.id);
  env.guild.channel.messages.cache.delete(records[0].messageId);
  const refresh = navigate(env, next, 'refresh');
  await handle(env, refresh);
  assert.match(responseText(refresh), /Original listing unavailable/);
  assert.equal(responseText(refresh).includes('Retired_Code_0'), false);
  assert.equal(responseText(refresh).includes('Archived reward 0'), false);
  assert.equal(env.guild.mutations.length, mutations);
  assert.deepEqual(await readIndex(env), originalIndex);
  for (const record of records) assert.deepEqual(await readRecord(env, record.nonce), record);
});

test('a passed announced expiry is truthful in the archive before periodic expiry has run', async t => {
  const env = await prepared(t);
  const record = await publish(env, { code: 'TimeSensitive', days: '1' });
  env.time = record.expiresAt;
  const saved = await readRecord(env, record.nonce);
  const opened = interaction(env, IDS.active);
  await handle(env, opened);
  assert.equal(responseText(opened).includes('TimeSensitive'), false);
  const archive = navigate(env, opened, 'filter', { values: ['archive'] });
  await handle(env, archive);
  assert.match(responseText(archive), /`TimeSensitive`/);
  assert.match(responseText(archive), /Announced expiry reached/);
  assert.match(responseText(archive), /does not verify redemption or award rewards/);
  assert.deepEqual(await readRecord(env, record.nonce), saved);
  assert.equal(saved.status, 'listed');
});

test('five worst-case code archive rows remain valid bounded flat V2 content', () => {
  const record = { nonce: 'b'.repeat(24), guildId: GUILD_ID, channelId: CHANNEL_ID,
    messageId: '400000000000000001', code: 'MixedCase'.repeat(4), reward: '@everyone **[]**'.repeat(20),
    status: 'withdrawn', withdrawReason: '@everyone **[]**'.repeat(20), expiresAt: Date.now(), historyAvailability: 'visible' };
  validateV2(buildGameCodeHistory({ records: Array(5).fill(record), filter: 'archive' }));
});


test('new code listings require fresh administrator authority after source reads', async t => {
  const env = await prepared(t);
  env.guild.ownerId = USER_ID;
  const formId = await openForm(env);
  const event = submit(env, formId, { values: { code: 'KeepMyCase_123' } });
  env.guild.beforeFetchMessage = async () => { env.guild.administrators.delete(ADMIN_ID); };
  await handle(env, event);
  assert.match(responseText(event), /current server administrator/);
  assert.equal(Object.keys((await readIndex(env)).records).length, 0);
  assert.equal(sends(env).length, 1);
  assert.deepEqual(env.guild.authorityReads, ['guild', 'roles', 'member']);
  const form = JSON.parse(await fs.readFile(path.join(env.dataDir, 'game-codes', 'forms', ADMIN_ID + '.json'), 'utf8'));
  assert.equal(form.usedAt, null);
});

test('code withdrawal detects revoked administrator rights after its card GET and preserves the exact listing', async t => {
  const env = await prepared(t);
  const record = await publish(env, { code: 'KeepMyCase_123' });
  const formId = await withdrawForm(env, record);
  const event = withdrawal(env, record, formId);
  env.guild.ownerId = USER_ID;
  env.guild.beforeFetchMessage = async id => { if (id === record.messageId) env.guild.administrators.delete(ADMIN_ID); };
  await handle(env, event);
  assert.match(responseText(event), /current server administrator/);
  assert.deepEqual(await readRecord(env, record.nonce), record);
  assert.equal((await readIndex(env)).active[record.nonce], true);
});

test('uncertain authority reads and a departed code administrator cannot create or withdraw listings', async t => {
  for (const action of ['add', 'withdraw']) for (const code of ['ECONNRESET', 10007]) {
    const env = await prepared(t);
    const record = action === 'add' ? null : await publish(env);
    const event = record ? withdrawal(env, record, await withdrawForm(env, record)) : submit(env, await openForm(env));
    const before = record ? await readRecord(env, record.nonce) : await readIndex(env);
    env.guild.authorityError = Object.assign(new Error('PRIVATE_AUTHORITY_RESPONSE'), { code, ...(code === 10007 ? { status: 404 } : {}) });
    await handle(env, event);
    assert.match(responseText(event), code === 10007 ? /current server administrator/ : /administrator access could not be verified/);
    assert.equal(responseText(event).includes('PRIVATE_AUTHORITY_RESPONSE'), false);
    assert.deepEqual(record ? await readRecord(env, record.nonce) : await readIndex(env), before);
    const form = JSON.parse(await fs.readFile(path.join(env.dataDir, 'game-codes', 'forms', ADMIN_ID + '.json'), 'utf8'));
    assert.equal(form.usedAt, null);
  }
});

test('a code reaching its expiry during authority verification expires instead of saving a late withdrawal', async t => {
  const env = await prepared(t);
  const record = await publish(env, { days: '1' });
  env.time = record.expiresAt - 1;
  const event = withdrawal(env, record, await withdrawForm(env, record));
  env.guild.beforeAuthorityMember = async () => { env.time = record.expiresAt; };
  await handle(env, event);
  const saved = await readRecord(env, record.nonce);
  assert.equal(saved.status, 'expired');
  assert.equal(saved.withdrawReason, '');
  assert.equal(saved.finalInteractionId, null);
  assert.match(responseText(event), /announced expiry/);
});

test('a new code withdrawal form supersedes an older decision while authority is being read', async t => {
  const env = await prepared(t);
  const record = await publish(env);
  const event = withdrawal(env, record, await withdrawForm(env, record));
  let replacement;
  env.guild.beforeAuthorityMember = async () => { replacement = await withdrawForm(env, record); };
  await handle(env, event);
  assert.ok(replacement);
  assert.match(responseText(event), /invalid, expired or already used/);
  assert.deepEqual(await readRecord(env, record.nonce), record);
  const current = JSON.parse(await fs.readFile(path.join(env.dataDir, 'game-codes', 'forms', ADMIN_ID + '.json'), 'utf8'));
  assert.ok(replacement.endsWith(current.nonce)); assert.equal(current.usedAt, null);
});

test('a code-publishing modal can supersede an earlier submission without waiting on its authority network read', { timeout: 5000 }, async t => {
  const env = await prepared(t);
  const original = await openForm(env);
  const event = submit(env, original);
  let replacement;
  env.guild.beforeAuthorityMember = async () => { replacement = await openForm(env); };
  await handle(env, event);
  assert.ok(replacement); assert.notEqual(replacement, original);
  assert.match(responseText(event), /invalid, expired or already used/);
  assert.deepEqual((await readIndex(env)).records, {});
  assert.equal(sends(env).length, 1);
});

test('a code-publishing form is checked again for expiry after the current administrator lookup', async t => {
  const env = await prepared(t);
  const event = submit(env, await openForm(env));
  env.guild.beforeAuthorityMember = async () => { env.time += 15 * 60_000; };
  await handle(env, event);
  assert.match(responseText(event), /expired/);
  assert.deepEqual((await readIndex(env)).records, {});
});

test('new code publishing and withdrawal recheck current public visibility and original messages after authority reads', async t => {
  for (const action of ['add', 'withdraw']) for (const change of ['private', 'deleted']) {
    const env = await prepared(t);
    const record = action === 'add' ? null : await publish(env);
    const event = record ? withdrawal(env, record, await withdrawForm(env, record)) : submit(env, await openForm(env));
    const before = record ? await readRecord(env, record.nonce) : await readIndex(env);
    const sourceId = event.message.id;
    env.guild.beforeAuthorityMember = async () => {
      if (change === 'private') env.guild.roles.everyone.permissions.remove(P.ViewChannel);
      else env.guild.channel.messages.cache.delete(sourceId);
    };
    const changes = env.guild.mutations.length;
    await handle(env, event);
    if (!record) assert.deepEqual((await readIndex(env)).records, before.records);
    else {
      const saved = await readRecord(env, record.nonce);
      assert.equal(saved.status, 'listed'); assert.equal(saved.withdrawReason, '');
      assert.equal(saved.finalInteractionId, null);
      assert.equal(saved.unavailable, change === 'deleted');
      if (change === 'private') assert.deepEqual(saved, before);
    }
    assert.equal(env.guild.mutations.length, changes);
  }
});

test('a channel changed during the last code-card read cannot authorize a new listing or withdrawal', async t => {
  for (const action of ['add', 'withdraw']) for (const change of ['private', 'deleted']) {
    const env = await prepared(t);
    const record = action === 'withdraw' ? await publish(env) : null;
    const event = record ? withdrawal(env, record, await withdrawForm(env, record)) : submit(env, await openForm(env));
    const before = env.guild.mutations.length;
    let reads = 0;
    env.guild.beforeFetchMessage = async () => {
      if (++reads !== 2) return;
      if (change === 'private') env.guild.roles.everyone.permissions = new PermissionsBitField();
      else env.guild.channels.cache.delete(CHANNEL_ID);
    };
    await handle(env, event);
    if (record) assert.equal((await readRecord(env, record.nonce)).status, 'listed', action + '/' + change);
    else assert.equal(Object.keys((await readIndex(env)).records).length, 0, action + '/' + change);
    assert.equal(env.guild.mutations.length, before, action + '/' + change);
  }
});

test('code history withholds saved code text when the channel becomes private during the final original-card read', async t => {
  const env = await prepared(t); const record = await publish(env, { code: 'Keep_My_Case' });
  const before = env.guild.mutations.length;
  env.guild.beforeFetchMessage = async id => {
    if (id === record.messageId) env.guild.roles.everyone.permissions = new PermissionsBitField();
  };
  const event = interaction(env, IDS.active); await handle(env, event);
  assert.doesNotMatch(responseText(event), /Keep_My_Case|starter reward/);
  assert.equal(env.guild.mutations.length, before);
  assert.equal((await readRecord(env, record.nonce)).code, 'Keep_My_Case');
});

test('code publication rechecks the public channel after its durable first-send marker and safely retries an unsent record', async t => {
  const env = await prepared(t); const formId = await openForm(env);
  const original = fs.rename; let changed = false;
  fs.rename = async (...args) => {
    const result = await original(...args);
    if (!changed && args[1] === path.join(env.dataDir, 'game-codes', 'items', formId + '.json')) {
      const current = await readRecord(env, formId);
      if (current.messageAttempted && !current.messageId) {
        changed = true; env.guild.roles.everyone.permissions = new PermissionsBitField();
      }
    }
    return result;
  };
  try { await handle(env, submit(env, formId)); }
  finally { fs.rename = original; }
  assert.equal(changed, true);
  assert.equal(sends(env).length, 1, 'Only the original public hub was sent.');
  assert.equal((await readRecord(env, formId)).messageAttempted, false, 'A proven unsent attempt can retry.');
  env.guild.roles.everyone.permissions = new PermissionsBitField([P.ViewChannel, P.SendMessages, P.ReadMessageHistory]);
  await run(env);
  assert.equal(sends(env).length, 2);
  assert.ok((await readRecord(env, formId)).messageId);
});

test('a code expiring during its post-marker channel read closes without sending a late active listing', async t => {
  const env = await prepared(t); const formId = await openForm(env);
  const original = env.guild.channels.fetch;
  let expired = false;
  env.guild.channels.fetch = async (...args) => {
    const channel = await original(...args);
    const record = await readRecord(env, formId).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!expired && record?.messageAttempted && !record.messageId) { expired = true; env.time = record.expiresAt; }
    return channel;
  };
  const event = submit(env, formId); await handle(env, event);
  assert.equal(expired, true);
  assert.equal(sends(env).length, 1);
  const record = await readRecord(env, formId);
  assert.equal(record.status, 'expired');
  assert.equal(record.messageId, null);
  assert.equal(record.messageAttempted, false);
  assert.equal((await readIndex(env)).active[formId], undefined);
  assert.match(responseText(event), /expiry has passed/);
  await run(env);
  assert.equal(sends(env).length, 1);
});

test('new code decisions reject authority revoked during the final exact source read', async t => {
  for (const action of ['add', 'withdraw']) await t.test(action, async () => {
    const env = await prepared(t);
    const record = action === 'withdraw' ? await publish(env, { code: 'PRESERVE_AFTER_REVOKE' }) : null;
    const formId = action === 'add' ? await openForm(env) : await withdrawForm(env, record);
    const event = action === 'add' ? submit(env, formId) : withdrawal(env, record, formId);
    env.guild.ownerId = '300000000000000099';
    const fetchMember = env.guild.members.fetch; let member; let reads = 0;
    env.guild.members.fetch = async request => { member = await fetchMember(request); return member; };
    env.guild.beforeFetchMessage = () => {
      if (++reads === 2) member.permissions = new PermissionsBitField(0n);
    };
    await handle(env, event);
    if (action === 'add') assert.equal(Object.keys((await readIndex(env)).records).length, 0);
    else assert.equal((await readRecord(env, record.nonce)).status, 'listed');
    assert.match(responseText(event), /administrator|access|verified/i);
  });
});

test('a lost final success reply does not overwrite a durably published code with a false pending response', async t => {
  const env = await prepared(t); const formId = await openForm(env);
  const event = submit(env, formId, { async editReply(payload) {
    this.calls.push({ action: 'reply', payload });
    throw Object.assign(new Error('Lost success response'), { code: 'ECONNRESET' });
  } });
  await handle(env, event);
  assert.ok((await readRecord(env, formId)).messageId);
  assert.equal(event.calls.filter(call => call.action === 'reply').length, 1);
  assert.match(responseText(event), /published/);
  assert.doesNotMatch(responseText(event), /still being checked/);
});

test('new code decisions reject a known deleted or replaced source during final local form reads', async t => {
  for (const action of ['add', 'withdraw']) for (const change of ['deleted', 'replaced']) await t.test(action + ':' + change, async () => {
    const env = await prepared(t);
    const record = action === 'withdraw' ? await publish(env, { code: 'PRESERVE_SOURCE_BINDING' }) : null;
    const formId = action === 'add' ? await openForm(env) : await withdrawForm(env, record);
    const event = action === 'add' ? submit(env, formId) : withdrawal(env, record, formId);
    const original = fs.readFile; let reads = 0;
    fs.readFile = async function (filename, ...args) {
      const result = await original.call(this, filename, ...args);
      if (filename === path.join(env.dataDir, 'game-codes', 'forms', ADMIN_ID + '.json') && ++reads === 2) {
        if (change === 'deleted') env.guild.channels.cache.delete(CHANNEL_ID);
        else env.guild.channels.cache.set(CHANNEL_ID, { ...env.guild.channel, viewable: false });
      }
      return result;
    };
    try { await handle(env, event); } finally { fs.readFile = original; }
    assert.equal(reads, 2);
    if (action === 'add') assert.equal(Object.keys((await readIndex(env)).records).length, 0);
    else assert.equal((await readRecord(env, record.nonce)).status, 'listed');
  });
});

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
const { provisionGiveaways, handleGiveawayInteraction, parseDuration, drawWinners } = require('../bot/giveaways.cjs');
const {
  GIVEAWAY_IDS: IDS, buildGiveawayPanel, buildGiveawayModal, buildGiveawayCard,
  buildGiveawayHelp, buildActiveGiveaways, buildGiveawayStatus, buildGiveawayHistory,
} = require('../bot/giveaway-content.cjs');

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
      value.mutations.push({ action: 'send', channelId, payload });
      if (value.rejectSendOnce) { const error = value.rejectSendOnce; value.rejectSendOnce = null; throw error; }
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
  value.channels.create = async () => { throw new Error('Giveaways must never create a channel.'); };
  value.channel = value.addChannel(CHANNEL_ID);
  value.addChannel(OTHER_CHANNEL_ID);
  return value;
}
async function environment(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pet-crackers-giveaways-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const primary = guild();
  const other = guild(OTHER_GUILD_ID);
  const client = { user: { id: BOT_ID }, guilds: { cache: new Collection([[GUILD_ID, primary], [OTHER_GUILD_ID, other]]) } };
  const env = { dataDir, guild: primary, other, client, time: Date.now(), nextInteraction: 500000000000000000n };
  await fs.writeFile(path.join(dataDir, 'server-layout.json'), JSON.stringify({ schema: 1, guildId: GUILD_ID,
    categoryIds: {}, channelIds: { giveaways: CHANNEL_ID }, completedVersion: null }));
  return env;
}
const options = env => ({ dataDir: env.dataDir, now: () => env.time });
const run = env => provisionGiveaways(env.client, options(env));
const handle = (env, interaction) => handleGiveawayInteraction(interaction, options(env));
const readIndex = env => fs.readFile(path.join(env.dataDir, 'giveaways.json'), 'utf8').then(JSON.parse);
const readRecord = (env, nonce) => fs.readFile(path.join(env.dataDir, 'giveaways', 'items', nonce + '.json'), 'utf8').then(JSON.parse);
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
  const event = interaction(env, IDS.create, { ...admin, ...changes });
  assert.equal(await handle(env, event), true);
  assert.equal(event.calls[0]?.action, 'modal');
  return event.calls[0].payload.custom_id.slice(IDS.form.length);
}
function submit(env, nonce, changes = {}) {
  const values = { prize: 'A custom community role', duration: '1h', winners: '2', details: 'Staff arrange delivery in this server.', ...changes.values };
  const fields = new ModalSubmitFields(Object.entries(values).map(([customId, value]) => ({
    type: ComponentType.Label, component: { type: ComponentType.TextInput, customId, value },
  })));
  return interaction(env, IDS.form + nonce, { ...admin, isButton: () => false, isModalSubmit: () => true, fields, ...changes });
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
async function cancellation(env, record, changes = {}) {
  const opened = cardAction(env, record, 'cancel', admin);
  await handle(env, opened);
  assert.equal(opened.calls[0]?.action, 'modal');
  const fields = new ModalSubmitFields([{ type: ComponentType.Label, component: {
    type: ComponentType.TextInput, customId: 'reason', value: 'The advertised prize is unavailable.',
  } }]);
  return interaction(env, opened.calls[0].payload.custom_id, { ...admin, message: opened.message,
    isButton: () => false, isModalSubmit: () => true, fields, ...changes });
}
function navigate(env, previous, action, changes = {}) {
  const message = clone(previous.replyMessage);
  const customId = message.components.flatMap(component => component.components || [])
    .find(component => component.custom_id?.endsWith(':' + action)).custom_id;
  return interaction(env, customId, { message, isButton: () => action !== 'filter',
    isStringSelectMenu: () => action === 'filter', ...changes });
}

test('an indexed open giveaway absent from its active queue fails closed without freeing capacity or changing entries', async t => {
  for (const legacy of [false, true]) {
    const env = await prepared(t); const record = await publish(env);
    const index = await readIndex(env); delete index.active[record.nonce];
    if (legacy) delete index.records[record.nonce].queued;
    const filename = path.join(env.dataDir, 'giveaways.json'); const bytes = JSON.stringify(index);
    await fs.writeFile(filename, bytes); const before = env.guild.mutations.length;
    const click = cardAction(env, record, 'enter'); await handle(env, click);
    assert.deepEqual((await readRecord(env, record.nonce)).entries, {});
    env.time = record.endsAt + 1;
    assert.equal((await run(env)).code, 'STATE_INVALID');
    assert.equal(await fs.readFile(filename, 'utf8'), bytes);
    assert.equal((await readRecord(env, record.nonce)).status, 'open');
    assert.equal(env.guild.mutations.length, before);
  }
});

test('legacy giveaway checks are bounded, persist progress across restart and block only genuinely new creation', async t => {
  const env = await prepared(t); const archived = [];
  for (let i = 0; i < 27; i++) {
    const record = await publish(env, { prize: 'Retained prize ' + i });
    await handle(env, cardAction(env, record, 'end', admin));
    archived.push(record.nonce); env.time += 60_001;
  }
  const due = await publish(env, { prize: 'Already accepted deadline', duration: '10m' });
  env.time = due.endsAt + 1;
  const filename = path.join(env.dataDir, 'giveaways.json'); const index = await readIndex(env);
  for (const id of archived) delete index.records[id].queued;
  await fs.writeFile(filename, JSON.stringify(index));
  const form = await openForm(env); const blocked = submit(env, form); await handle(env, blocked);
  assert.match(responseText(blocked), /being checked after an update/);
  assert.equal(Object.keys((await readIndex(env)).records).length, 28);
  const first = await run(env);
  assert.equal(first.status, 'pending'); assert.equal(first.code, 'INTEGRITY_CHECK_PENDING'); assert.equal(first.integrityRemaining, 2);
  const partiallyChecked = await readIndex(env);
  assert.equal(archived.filter(id => partiallyChecked.records[id].queued === false).length, 25);
  assert.equal((await readRecord(env, due.nonce)).status, 'ended', 'Accepted deadlines continue while legacy archives are being checked.');
  assert.equal(partiallyChecked.records[due.nonce].queued, false);
  env.client = { ...env.client }; // Recovery uses the persisted cursor, not a client-local completion flag.
  const second = await run(env); assert.equal(second.status, 'complete'); assert.equal(second.integrityRemaining, 0);
  for (const id of archived) assert.equal((await readRecord(env, id)).status, 'ended');
  await handle(env, submit(env, form));
  assert.equal((await readIndex(env)).records[form].queued, true);
});

test('the giveaway integrity byte budget and shared orphan budget preserve archives without a full scan', async t => {
  const env = await prepared(t); const archived = [];
  for (let i = 0; i < 4; i++) {
    const record = await publish(env, { prize: 'Large archive ' + i });
    await handle(env, cardAction(env, record, 'end', admin));
    const saved = await readRecord(env, record.nonce); saved.retainedLegacyData = 'x'.repeat(1_500_000);
    await fs.writeFile(path.join(env.dataDir, 'giveaways', 'items', record.nonce + '.json'), JSON.stringify(saved));
    archived.push(record.nonce); env.time += 60_001;
  }
  const filename = path.join(env.dataDir, 'giveaways.json'); const state = await readIndex(env);
  for (const meta of Object.values(state.records)) delete meta.queued;
  delete state.records[archived[0]];
  await fs.writeFile(filename, JSON.stringify(state));
  const before = env.guild.mutations.length;
  const first = await run(env);
  assert.equal(first.code, 'INTEGRITY_CHECK_PENDING'); assert.equal(first.integrityRemaining, 2);
  assert.equal(Object.values((await readIndex(env)).records).filter(meta => meta.queued === false).length, 2);
  assert.equal((await run(env)).integrityRemaining, 0);
  assert.equal(env.guild.mutations.length, before);
  for (const id of archived) assert.equal((await readRecord(env, id)).retainedLegacyData.length, 1_500_000);
});

test('an accepted giveaway orphan can finish while unrelated legacy archives still await checking', async t => {
  const env = await prepared(t); const old = await publish(env);
  await handle(env, cardAction(env, old, 'end', admin)); env.time += 60_001;
  const form = await openForm(env); const filename = path.join(env.dataDir, 'giveaways.json');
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

test('giveaway integrity errors never rewrite a partly checked index or reset retained panel evidence', async t => {
  for (const change of ['missing', 'corrupt', 'queued-null', 'unexpected-file', 'missing-index']) {
    const env = await prepared(t); const record = await publish(env);
    await handle(env, cardAction(env, record, 'end', admin));
    const indexFile = path.join(env.dataDir, 'giveaways.json'); const index = await readIndex(env);
    delete index.records[record.nonce].queued;
    if (change === 'queued-null') index.records[record.nonce].queued = null;
    const bytes = JSON.stringify(index); await fs.writeFile(indexFile, bytes);
    const file = path.join(env.dataDir, 'giveaways', 'items', record.nonce + '.json');
    if (change === 'missing' || change === 'missing-index') await fs.unlink(file);
    if (change === 'corrupt') await fs.writeFile(file, '{broken');
    if (change === 'unexpected-file') await fs.writeFile(path.join(env.dataDir, 'giveaways', 'items', 'broken-record.json'), '{}');
    if (change === 'missing-index') await fs.unlink(indexFile);
    const before = env.guild.mutations.length;
    assert.equal((await run(env)).code, 'STATE_INVALID', change);
    if (change === 'missing-index') await assert.rejects(fs.access(indexFile), { code: 'ENOENT' });
    else assert.equal(await fs.readFile(indexFile, 'utf8'), bytes, change);
    assert.equal(env.guild.mutations.length, before, change);
  }
});

test('a giveaway terminal write concurrent with its local integrity read neither deadlocks nor looks corrupt', { timeout: 5000 }, async t => {
  const env = await prepared(t); const record = await publish(env);
  await handle(env, cardAction(env, record, 'enter'));
  const filename = path.join(env.dataDir, 'giveaways', 'items', record.nonce + '.json');
  const indexFile = path.join(env.dataDir, 'giveaways.json'); const index = await readIndex(env);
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
      const pending = JSON.parse(await fs.readFile(source, 'utf8'));
      assert.equal(pending.status, 'ended'); assert.deepEqual(pending.winners, [USER_ID]);
      // Windows may reject replacing an open destination. Signal the local
      // writer, then let the old read close before the actual atomic replace.
      atRename(); await readClosed;
    }
    return rename(source, destination, ...args);
  });
  env.guild.beforeEdit = async message => {
    if (message.id !== record.messageId) return;
    const saved = await readRecord(env, record.nonce);
    assert.equal(saved.status, 'ended'); assert.deepEqual(saved.winners, [USER_ID]); durableEdits++;
  };
  const audit = run(env); await reading;
  const ending = handle(env, cardAction(env, record, 'end', admin));
  try { await writing; } finally { resume(); }
  const [result] = await Promise.all([audit, ending]);
  assert.equal(result.status, 'complete');
  assert.equal(oldSnapshot.status, 'open'); assert.ok(durableEdits > 0);
  const final = await readRecord(env, record.nonce);
  assert.equal(final.status, 'ended'); assert.deepEqual(final.winners, [USER_ID]);
  const current = await readIndex(env);
  assert.equal(current.active[record.nonce], undefined); assert.equal(current.records[record.nonce].queued, false);
});

test('a bad giveaway body aborts the whole local audit batch after a valid orphan without rewriting either record', async t => {
  const env = await prepared(t); const first = await publish(env);
  await handle(env, cardAction(env, first, 'end', admin)); env.time += 60_001;
  const second = await publish(env); await handle(env, cardAction(env, second, 'end', admin));
  const filename = path.join(env.dataDir, 'giveaways.json'); const index = await readIndex(env);
  delete index.records[first.nonce]; delete index.records[second.nonce].queued;
  const bytes = JSON.stringify(index); await fs.writeFile(filename, bytes);
  const firstFile = path.join(env.dataDir, 'giveaways', 'items', first.nonce + '.json');
  const firstBytes = await fs.readFile(firstFile, 'utf8');
  await fs.writeFile(path.join(env.dataDir, 'giveaways', 'items', second.nonce + '.json'), '{broken');
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.equal(await fs.readFile(filename, 'utf8'), bytes);
  assert.equal(await fs.readFile(firstFile, 'utf8'), firstBytes);
});

test('private results paginate every saved draw without changing winners or publishing messages', async t => {
  const env = await prepared(t);
  const records = [];
  for (let index = 0; index < 6; index++) {
    const record = await publish(env, { prize: 'Saved prize ' + index, winners: '1' });
    await handle(env, cardAction(env, record, 'enter'));
    await handle(env, cardAction(env, record, 'end', admin));
    records.push(await readRecord(env, record.nonce));
    env.time += 60_001;
  }
  const originalIndex = await readIndex(env);
  const mutations = env.guild.mutations.length;
  const opened = interaction(env, IDS.active);
  await handle(env, opened);
  assert.match(responseText(opened), /No giveaways are open or awaiting a draw/);
  const results = navigate(env, opened, 'filter', { values: ['results'] });
  await handle(env, results);
  assert.match(responseText(results), /Page 1 of 2 · 6 results/);
  assert.match(responseText(results), /Saved prize 5/);
  assert.equal(responseText(results).includes('Saved prize 0'), false);
  assert.equal(results.replyMessage.id, opened.replyMessage.id);
  assert.equal(results.calls[0].action, 'deferUpdate');
  validateV2(results.calls.at(-1).payload);
  // An existing private view remains usable if staff remove the public hub.
  env.guild.channel.messages.cache.delete(opened.message.id);
  const next = navigate(env, results, 'next');
  await handle(env, next);
  assert.match(responseText(next), /Page 2 of 2 · 6 results/);
  assert.match(responseText(next), /Saved prize 0/);
  assert.match(responseText(next), new RegExp('<@' + USER_ID + '>'));
  assert.equal(env.guild.mutations.length, mutations);
  assert.deepEqual(await readIndex(env), originalIndex);
  for (const record of records) assert.deepEqual(await readRecord(env, record.nonce), record);
});

test('a due giveaway stays visible as drawing pending, and removed originals reveal no saved content', async t => {
  const env = await prepared(t);
  const record = await publish(env, { prize: 'Pending community prize', duration: '10m' });
  await handle(env, cardAction(env, record, 'enter'));
  env.time = record.endsAt;
  const before = await readRecord(env, record.nonce);
  const mutations = env.guild.mutations.length;
  const opened = interaction(env, IDS.active);
  await handle(env, opened);
  assert.match(responseText(opened), /Drawing pending · Entries are closed/);
  assert.match(responseText(opened), /Pending community prize/);
  assert.equal(responseText(opened).includes('Ended ·'), false);
  const results = navigate(env, opened, 'filter', { values: ['results'] });
  await handle(env, results);
  assert.match(responseText(results), /No completed giveaways have been saved/);
  assert.deepEqual(await readRecord(env, record.nonce), before);
  const active = navigate(env, results, 'filter', { values: ['active'] });
  await handle(env, active);
  env.guild.channel.messages.cache.delete(record.messageId);
  const refreshed = navigate(env, active, 'refresh');
  await handle(env, refreshed);
  assert.match(responseText(refreshed), /Original giveaway unavailable/);
  assert.equal(responseText(refreshed).includes('Pending community prize'), false);
  assert.equal(env.guild.mutations.length, mutations);
  assert.deepEqual(await readRecord(env, record.nonce), before);
});

test('five worst-case giveaway result rows serialize through the real SDK within V2 limits', () => {
  const record = { nonce: 'a'.repeat(24), guildId: GUILD_ID, channelId: CHANNEL_ID,
    messageId: '400000000000000001', prize: '@everyone **[]**'.repeat(10), winnerCount: 10,
    winners: Array.from({ length: 10 }, (_, index) => String(BigInt(USER_ID) + BigInt(index))),
    status: 'ended', historyAvailability: 'visible', endsAt: Date.now() };
  for (const state of [record, { ...record, status: 'cancelled', cancelReason: '@everyone [] **'.repeat(15) },
    { ...record, status: 'open', historyDrawingPending: true }]) {
    validateV2(buildGiveawayHistory({ records: Array(5).fill(state), filter: 'results' }));
  }
});

test('uncertain initial acknowledgements never trigger a second response or mutate saved giveaways', async t => {
  const env = await prepared(t);
  const fail = flag => async function (payload) {
    this.calls.push({ action: 'defer', payload }); this.deferred = flag;
    throw Object.assign(new Error('Unknown acknowledgement outcome'), { code: 'ECONNRESET' });
  };
  const id = await openForm(env);
  for (const flag of [false, true]) {
    const event = submit(env, id, { deferReply: fail(flag) });
    env.guild.ioGuard = () => assert.fail('Failed ACK must not reach Discord mutations.');
    await handle(env, event); assert.equal(event.calls.length, 1);
    assert.deepEqual((await readIndex(env)).records, {});
  }
  delete env.guild.ioGuard;
  const record = await publish(env);
  for (const event of [cardAction(env, record, 'enter', { deferReply: fail(false) }),
    cardAction(env, record, 'end', { ...admin, deferReply: fail(true) })]) {
    env.guild.ioGuard = () => assert.fail('Failed ACK must not fetch or edit a card.');
    await handle(env, event); assert.equal(event.calls.length, 1);
  }
  const saved = await readRecord(env, record.nonce);
  assert.deepEqual(saved.entries, {}); assert.deepEqual(saved.winners, []);
  assert.equal(saved.status, 'open'); assert.equal(saved.revision, 0);
});

test('lost creation and cancellation modal responses are never followed by a second initial reply', async t => {
  const env = await prepared(t);
  const record = await publish(env);
  for (const type of ['create', 'cancel']) {
    for (const flag of [false, true]) {
      const event = type === 'create' ? interaction(env, IDS.create, admin) : cardAction(env, record, 'cancel', admin);
      event.showModal = async function (modal) {
        this.calls.push({ action: 'modal', payload: modal.toJSON() }); this.replied = flag;
        throw Object.assign(new Error('Lost modal response'), { code: 'ECONNRESET' });
      };
      env.guild.ioGuard = () => assert.fail('Opening a modal is local-only.');
      await handle(env, event); assert.equal(event.calls.length, 1);
      assert.equal(event.calls[0].action, 'modal');
    }
  }
  assert.equal(sends(env).length, 2);
  assert.equal((await readRecord(env, record.nonce)).status, 'open');
});

test('real SDK Components V2, native Label modals, English content and all entry routes serialize', () => {
  const nonce = 'a'.repeat(24);
  const record = { nonce, guildId: GUILD_ID, channelId: CHANNEL_ID, messageId: '400000000000000001', hostId: ADMIN_ID,
    prize: 'Custom role ' + '*'.repeat(88), details: '@everyone **[]**'.repeat(31), winnerCount: 10, entries: {},
    endsAt: Date.now() + 3600000, status: 'open', winners: [], cancelReason: '' };
  for (const payload of [buildGiveawayPanel(), buildGiveawayCard({ giveaway: record }), buildGiveawayHelp(),
    buildActiveGiveaways(Array(10).fill(record)), buildGiveawayStatus('Saved.', record)]) validateV2(payload);
  const custom = buildGiveawayPanel({ emojiIds: { pc_gift: '600000000000000001' } });
  assert.ok(JSON.stringify(custom).includes('600000000000000001'));
  for (const kind of ['create', 'cancel']) {
    const modal = buildGiveawayModal({ nonce, kind }).toJSON();
    assert.equal(modal.custom_id, IDS.form + nonce);
    assert.equal(modal.components.length, kind === 'create' ? 4 : 1);
    assert.ok(modal.components.every(component => component.type === ComponentType.Label));
    assert.deepEqual(new ModalBuilder(modal).toJSON(), modal);
  }
  const payload = buildGiveawayCard({ giveaway: record });
  const rest = MessagePayload.create({ client: new Client({ intents: [] }) }, payload).resolveBody().body;
  assert.ok(rest.flags & MessageFlags.IsComponentsV2);
  assert.equal(rest.embeds, undefined);
  assert.doesNotMatch(messageText(payload), /@everyone/);
});

test('duration bounds and crypto draw selection enforce unique winners without replacement', () => {
  assert.equal(parseDuration('10m'), 600000);
  assert.equal(parseDuration('1h'), 3600000);
  assert.equal(parseDuration('7d'), 604800000);
  assert.equal(parseDuration('30'), 1800000);
  for (const value of ['9m', '8d', '0', '-1h', '1.5h', '999999999d', '1h 2m', 'NaN']) assert.throws(() => parseDuration(value));
  const ids = Array.from({ length: 100 }, (_, i) => (700000000000000001n + BigInt(i)).toString());
  const calls = [];
  const winners = drawWinners(ids, 10, size => { calls.push(size); return size - 1; });
  assert.equal(new Set(winners).size, 10);
  assert.deepEqual(calls, [100, 99, 98, 97, 96, 95, 94, 93, 92, 91]);
  assert.deepEqual(drawWinners([], 3), []);
  assert.deepEqual(new Set(drawWinners(ids.slice(0, 2), 10)), new Set(ids.slice(0, 2)));
  assert.throws(() => drawWinners([USER_ID, USER_ID], 1));
  assert.throws(() => drawWinners(ids, 10, () => 100));
});

test('the hub posts once in the saved public channel and respects manual deletion and wrong bindings', async t => {
  const env = await prepared(t);
  assert.equal(sends(env).length, 1);
  assert.equal((await run(env)).status, 'complete');
  assert.equal(sends(env).length, 1);
  assert.equal(env.other.mutations.length, 0);
  env.guild.channel.messages.cache.clear();
  assert.equal((await run(env)).code, 'MESSAGE_UNAVAILABLE');
  assert.equal(sends(env).length, 1);
  const state = await readIndex(env);
  state.guildId = OTHER_GUILD_ID;
  await fs.writeFile(path.join(env.dataDir, 'giveaways.json'), JSON.stringify(state));
  assert.equal((await run(env)).code, 'GUILD_BINDING_CONFLICT');
  assert.equal(sends(env).length, 1);
});

test('only administrators open creation forms; opening the modal performs no network calls', async t => {
  const env = await prepared(t);
  env.guild.ioGuard = () => assert.fail('No network is allowed before showModal.');
  const unauthorized = interaction(env, IDS.create);
  await handle(env, unauthorized);
  assert.match(responseText(unauthorized), /Only server administrators/);
  assert.equal(unauthorized.calls.some(call => call.action === 'modal'), false);
  const nonce = await openForm(env);
  assert.match(nonce, /^[a-f0-9]{24}$/);
});

test('submission acknowledges before network calls, saves its slot before posting, and replay cannot duplicate', async t => {
  const env = await prepared(t);
  const nonce = await openForm(env);
  const event = submit(env, nonce);
  env.guild.ioGuard = () => assert.equal(event.deferred, true);
  const original = env.guild.channel.send;
  env.guild.channel.send = async payload => {
    const state = await readIndex(env);
    const record = await readRecord(env, nonce);
    assert.equal(state.active[nonce], true);
    assert.equal(record.messageAttempted, true);
    return original(payload);
  };
  await handle(env, event);
  delete env.guild.ioGuard;
  const record = await readRecord(env, nonce);
  assert.ok(record.messageId);
  assert.equal(record.status, 'open');
  const replay = submit(env, nonce);
  await handle(env, replay);
  assert.equal(sends(env).length, 2);
  assert.match(responseText(replay), /already used/);
});

test('forged actors, source messages, expired forms and invalid durations cannot create giveaways', async t => {
  for (const kind of ['actor', 'message', 'guild', 'expired', 'duration', 'winners']) {
    const env = await prepared(t);
    const nonce = await openForm(env);
    const event = submit(env, nonce);
    if (kind === 'actor') event.user = { id: OTHER_USER_ID, bot: false };
    if (kind === 'message') event.message = { ...event.message, id: '400000000000000099' };
    if (kind === 'guild') event.guildId = OTHER_GUILD_ID;
    if (kind === 'expired') env.time += 16 * 60000;
    if (kind === 'duration') event.fields = submit(env, nonce, { values: { duration: '8d' } }).fields;
    if (kind === 'winners') event.fields = submit(env, nonce, { values: { winners: '11' } }).fields;
    await handle(env, event);
    assert.equal(Object.keys((await readIndex(env)).records).length, 0, kind);
    assert.equal(sends(env).length, 1, kind);
  }
});

test('human entries are directional, independent, replay-safe and never accept bots or forged cards', async t => {
  const env = await prepared(t);
  const record = await publish(env);
  const entry = cardAction(env, record, 'enter');
  await handle(env, entry);
  await handle(env, cardAction(env, record, 'enter'));
  let saved = await readRecord(env, record.nonce);
  assert.equal(saved.entries[USER_ID].entered, true);
  await handle(env, cardAction(env, record, 'leave'));
  await handle(env, cardAction(env, record, 'leave'));
  await handle(env, cardAction(env, record, 'enter', { id: entry.id }));
  saved = await readRecord(env, record.nonce);
  assert.equal(saved.entries[USER_ID].entered, false);
  await handle(env, cardAction(env, record, 'enter', { user: { id: OTHER_USER_ID, bot: false } }));
  await handle(env, cardAction(env, record, 'enter', { user: { id: BOT_ID, bot: true } }));
  const forged = cardAction(env, record, 'enter');
  forged.message = { ...forged.message, author: { id: OTHER_USER_ID } };
  await handle(env, forged);
  saved = await readRecord(env, record.nonce);
  assert.equal(saved.entries[OTHER_USER_ID].entered, true);
  assert.equal(saved.entries[USER_ID].entered, false);
  assert.equal(saved.entries[BOT_ID], undefined);
});

test('out-of-order ACK responses cannot reverse Enter then Leave and both ACKs start immediately', async t => {
  const env = await prepared(t);
  const record = await publish(env);
  let firstAck;
  const enter = cardAction(env, record, 'enter', { async deferReply(payload) {
    this.calls.push({ action: 'defer', payload });
    await new Promise(resolve => { firstAck = resolve; });
    this.deferred = true;
  } });
  const leave = cardAction(env, record, 'leave');
  const pending = handle(env, enter);
  const second = handle(env, leave);
  assert.equal(leave.deferred, true);
  assert.equal(typeof firstAck, 'function');
  firstAck();
  await Promise.all([pending, second]);
  assert.equal((await readRecord(env, record.nonce)).entries[USER_ID].entered, false);
});

test('deadline draw saves unique winners once and closes entry even before the next polling tick', async t => {
  const env = await prepared(t);
  const record = await publish(env, { duration: '10m', winners: '10' });
  await handle(env, cardAction(env, record, 'enter'));
  await handle(env, cardAction(env, record, 'enter', { user: { id: OTHER_USER_ID, bot: false } }));
  env.time = record.endsAt;
  const late = cardAction(env, record, 'enter', { user: { id: ADMIN_ID, bot: false } });
  await handle(env, late);
  const ended = await readRecord(env, record.nonce);
  assert.equal(ended.status, 'ended');
  assert.deepEqual(new Set(ended.winners), new Set([USER_ID, OTHER_USER_ID]));
  assert.equal(ended.entries[ADMIN_ID], undefined);
  const frozen = clone(ended.winners);
  await handle(env, cardAction(env, ended, 'end', admin));
  await run(env);
  assert.deepEqual((await readRecord(env, record.nonce)).winners, frozen);
  assert.equal((await readIndex(env)).active[record.nonce], undefined);
});

test('polling after a restart ends due giveaways, including an empty draw, even if the hub was removed', async t => {
  const env = await prepared(t);
  const record = await publish(env, { duration: '10m' });
  env.guild.channel.messages.cache.delete(env.guild.channel.messages.cache.first().id);
  env.time = record.endsAt + 1000;
  await run(env);
  const ended = await readRecord(env, record.nonce);
  assert.equal(ended.status, 'ended');
  assert.deepEqual(ended.winners, []);
  assert.equal(ended.finalizedBy, BOT_ID);
  assert.equal(env.guild.channel.messages.cache.size, 1);
});

test('End Now requires current administrator permissions and commits winners before the public edit', async t => {
  const env = await prepared(t);
  const record = await publish(env);
  await handle(env, cardAction(env, record, 'enter'));
  const forbidden = cardAction(env, record, 'end');
  await handle(env, forbidden);
  assert.match(responseText(forbidden), /Only server administrators/);
  assert.equal((await readRecord(env, record.nonce)).status, 'open');
  env.guild.beforeEdit = async () => {
    const saved = await readRecord(env, record.nonce);
    assert.equal(saved.status, 'ended');
    assert.deepEqual(saved.winners, [USER_ID]);
  };
  await handle(env, cardAction(env, record, 'end', admin));
  delete env.guild.beforeEdit;
  const ended = await readRecord(env, record.nonce);
  assert.equal(ended.finalizedBy, ADMIN_ID);
  assert.deepEqual(ended.winners, [USER_ID]);
});

test('lost result-edit response cannot redraw, and stored winners repair their public card after restart', async t => {
  const env = await prepared(t);
  const record = await publish(env, { duration: '10m', winners: '1' });
  await handle(env, cardAction(env, record, 'enter'));
  await handle(env, cardAction(env, record, 'enter', { user: { id: OTHER_USER_ID, bot: false } }));
  env.time = record.endsAt + 1;
  env.guild.loseEditResponseOnce = true;
  await run(env);
  const pending = await readRecord(env, record.nonce);
  assert.equal(pending.status, 'ended');
  assert.equal(pending.winners.length, 1);
  assert.notEqual(pending.renderedRevision, pending.revision);
  assert.equal((await readIndex(env)).active[record.nonce], true);
  const original = clone(pending.winners);
  await run(env);
  const recovered = await readRecord(env, record.nonce);
  assert.deepEqual(recovered.winners, original);
  assert.equal(recovered.renderedRevision, recovered.revision);
  assert.equal((await readIndex(env)).active[record.nonce], undefined);
});

test('cancel is an administrator-only, bound reason modal that draws nobody and survives replay', async t => {
  const env = await prepared(t);
  const record = await publish(env);
  await handle(env, cardAction(env, record, 'enter'));
  const forbidden = cardAction(env, record, 'cancel');
  await handle(env, forbidden);
  assert.equal(forbidden.calls.some(call => call.action === 'modal'), false);
  const start = cardAction(env, record, 'cancel', admin);
  env.guild.ioGuard = () => assert.fail('Cancel modal must not wait for REST.');
  await handle(env, start);
  delete env.guild.ioGuard;
  const formId = start.calls[0].payload.custom_id.slice(IDS.form.length);
  const fields = new ModalSubmitFields([{ type: ComponentType.Label, component: { type: ComponentType.TextInput, customId: 'reason', value: 'The advertised prize is unavailable.' } }]);
  const submitted = interaction(env, IDS.form + formId, { ...admin, message: start.message,
    isButton: () => false, isModalSubmit: () => true, fields });
  await handle(env, submitted);
  const cancelled = await readRecord(env, record.nonce);
  assert.equal(cancelled.status, 'cancelled');
  assert.deepEqual(cancelled.winners, []);
  assert.equal(cancelled.cancelReason, 'The advertised prize is unavailable.');
  assert.equal((await readIndex(env)).active[record.nonce], undefined);
  await handle(env, interaction(env, IDS.form + formId, { ...admin, message: start.message, isButton: () => false, isModalSubmit: () => true, fields }));
  assert.deepEqual((await readRecord(env, record.nonce)).winners, []);
});

test('a lost successful giveaway POST recovers by its exact nonce without another send', async t => {
  const env = await prepared(t);
  env.guild.loseSendResponseOnce = true;
  const record = await publish(env);
  assert.equal(record.messageId, null);
  assert.equal(record.messageAttempted, true);
  assert.equal(sends(env).length, 2);
  await run(env);
  const recovered = await readRecord(env, record.nonce);
  assert.ok(recovered.messageId);
  assert.equal(sends(env).length, 2);
});

test('an uncertain absent POST is not retried, while a definitive rejection can retry safely', async t => {
  for (const rejected of [false, true]) {
    const env = await prepared(t);
    env.guild.rejectSendOnce = rejected ? Object.assign(new Error('Forbidden'), { status: 403, code: 50013 })
      : Object.assign(new Error('Uncertain request'), { code: 'ECONNRESET' });
    const record = await publish(env);
    assert.equal(record.messageAttempted, !rejected);
    await run(env);
    assert.equal(sends(env).length, rejected ? 3 : 2);
    assert.equal(!!(await readRecord(env, record.nonce)).messageId, rejected);
  }
});

test('deleted giveaway cards remain deleted and inconclusive reads never mark deletion or consume entries', async t => {
  const env = await prepared(t);
  const record = await publish(env);
  const originalFetch = env.guild.channel.messages.fetch;
  env.guild.channel.messages.fetch = async options => options.message === record.messageId ? null : originalFetch(options);
  await handle(env, cardAction(env, record, 'enter'));
  let saved = await readRecord(env, record.nonce);
  assert.equal(saved.unavailable, false);
  assert.deepEqual(saved.entries, {});
  env.guild.channel.messages.fetch = originalFetch;
  const event = cardAction(env, record, 'enter');
  env.guild.channel.messages.cache.delete(record.messageId);
  await handle(env, event);
  saved = await readRecord(env, record.nonce);
  assert.equal(saved.unavailable, true);
  assert.equal((await readIndex(env)).active[record.nonce], undefined);
  await run(env);
  assert.equal(sends(env).length, 2);
  assert.equal(env.guild.channel.messages.cache.size, 1);
});

test('one-minute host cooldown and ten active giveaways are enforced without extra posts', async t => {
  const env = await prepared(t);
  await publish(env);
  let nonce = await openForm(env);
  const tooSoon = submit(env, nonce);
  await handle(env, tooSoon);
  assert.match(responseText(tooSoon), /one minute/);
  assert.equal(sends(env).length, 2);
  for (let i = 0; i < 9; i++) { env.time += 60001; await publish(env, { duration: '7d' }); }
  env.time += 60001;
  nonce = await openForm(env);
  const full = submit(env, nonce);
  await handle(env, full);
  assert.match(responseText(full), /Ten giveaways/);
  assert.equal(Object.keys((await readIndex(env)).active).length, 10);
  assert.equal(sends(env).length, 11);
});

test('a crash between record and index writes recovers a single giveaway and missing index never resets surviving records', async t => {
  const env = await prepared(t);
  const record = await publish(env);
  const state = await readIndex(env);
  delete state.records[record.nonce];
  delete state.active[record.nonce];
  await fs.writeFile(path.join(env.dataDir, 'giveaways.json'), JSON.stringify(state));
  await run(env);
  assert.equal((await readIndex(env)).active[record.nonce], true);
  assert.equal(sends(env).length, 2);
  await fs.unlink(path.join(env.dataDir, 'giveaways.json'));
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.equal(sends(env).length, 2);
});

test('private or moved public channels and tampered persisted states cannot publish or change entries', async t => {
  const env = await prepared(t);
  const record = await publish(env);
  env.guild.roles.everyone.permissions = new PermissionsBitField();
  await handle(env, cardAction(env, record, 'enter'));
  assert.deepEqual((await readRecord(env, record.nonce)).entries, {});
  env.guild.roles.everyone.permissions = new PermissionsBitField(P.ViewChannel);
  const file = path.join(env.dataDir, 'giveaways', 'items', record.nonce + '.json');
  const original = await fs.readFile(file, 'utf8');
  await fs.writeFile(file, '{broken');
  await handle(env, cardAction(env, record, 'enter'));
  assert.equal(await fs.readFile(file, 'utf8'), '{broken');
  await fs.writeFile(file, original);
  assert.equal(sends(env).length, 2);
});

test('a new unique giveaway can publish in a channel with more than a thousand unrelated messages', async t => {
  const env = await prepared(t);
  for (let i = 0; i < 1001; i++) env.guild.channel.addMessage({ components: [] }, OTHER_USER_ID);
  const record = await publish(env);
  assert.ok(record.messageId);
  assert.equal(sends(env).length, 2);
});

test('active list and help replies remain private and do not send new channel messages', async t => {
  const env = await prepared(t);
  const record = await publish(env);
  for (const id of [IDS.active, IDS.help]) {
    const event = interaction(env, id);
    await handle(env, event);
    assert.equal(event.calls[0].action, 'defer');
    assert.ok(event.calls[0].payload.flags & MessageFlags.Ephemeral);
    assert.equal(sends(env).length, 2);
  }
  const active = interaction(env, IDS.active);
  await handle(env, active);
  assert.match(responseText(active), new RegExp(record.messageId));
});

test('polling completes at most five due giveaways per pass and continues the rest on the next pass', async t => {
  const env = await prepared(t);
  const records = [];
  for (let i = 0; i < 10; i++) {
    records.push(await publish(env, { duration: '7d' }));
    env.time += 60001;
  }
  env.time = Math.max(...records.map(record => record.endsAt)) + 1;
  assert.equal((await run(env)).completed, 5);
  assert.equal(Object.keys((await readIndex(env)).active).length, 5);
  assert.equal((await run(env)).completed, 5);
  assert.equal(Object.keys((await readIndex(env)).active).length, 0);
  assert.equal(sends(env).length, 11);
});

test('a definitively rejected unpublished giveaway expires without posting a late entry card or drawing winners', async t => {
  const env = await prepared(t);
  env.guild.rejectSendOnce = Object.assign(new Error('Forbidden'), { status: 403, code: 50013 });
  const record = await publish(env, { duration: '10m' });
  assert.equal(record.messageId, null);
  assert.equal(record.messageAttempted, false);
  env.time = record.endsAt + 1;
  await run(env);
  const expired = await readRecord(env, record.nonce);
  assert.equal(expired.status, 'cancelled');
  assert.match(expired.cancelReason, /Publishing did not complete/);
  assert.deepEqual(expired.winners, []);
  assert.equal(sends(env).length, 2);
  assert.equal((await readIndex(env)).active[record.nonce], undefined);
});

test('fresh administrator authority blocks giveaway creation after revocation during source reads', async t => {
  const env = await prepared(t);
  env.guild.ownerId = USER_ID;
  const formId = await openForm(env);
  const event = submit(env, formId);
  env.guild.beforeFetchMessage = async () => { env.guild.administrators.delete(ADMIN_ID); };
  await handle(env, event);
  assert.match(responseText(event), /current server administrator/);
  assert.equal(Object.keys((await readIndex(env)).records).length, 0);
  assert.equal(sends(env).length, 1);
  assert.deepEqual(env.guild.authorityReads, ['guild', 'roles', 'member']);
  const form = JSON.parse(await fs.readFile(path.join(env.dataDir, 'giveaways', 'forms', ADMIN_ID + '.json'), 'utf8'));
  assert.equal(form.usedAt, null);
});

test('End Now and cancellation recheck team rights after slow source reads without changing saved entries', async t => {
  for (const action of ['end', 'cancel']) {
    const env = await prepared(t);
    const record = await publish(env);
    await handle(env, cardAction(env, record, 'enter'));
    const before = await readRecord(env, record.nonce);
    const event = action === 'cancel' ? await cancellation(env, record) : cardAction(env, record, 'end', admin);
    env.guild.ownerId = USER_ID;
    env.guild.beforeFetchMessage = async id => { if (id === record.messageId) env.guild.administrators.delete(ADMIN_ID); };
    const changes = env.guild.mutations.length;
    await handle(env, event);
    assert.match(responseText(event), /current server administrator/);
    assert.deepEqual(await readRecord(env, record.nonce), before);
    assert.equal(env.guild.mutations.length, changes);
  }
});

test('an uncertain current administrator read cannot consume a giveaway decision or expose raw errors', async t => {
  for (const action of ['create', 'end', 'cancel']) {
    const env = await prepared(t);
    const record = action === 'create' ? null : await publish(env);
    const event = action === 'create' ? submit(env, await openForm(env))
      : action === 'end' ? cardAction(env, record, 'end', admin) : await cancellation(env, record);
    const before = record ? await readRecord(env, record.nonce) : await readIndex(env);
    env.guild.authorityError = new Error('PRIVATE_AUTHORITY_RESPONSE');
    const changes = env.guild.mutations.length;
    await handle(env, event);
    assert.match(responseText(event), /administrator access could not be verified/);
    assert.equal(responseText(event).includes('PRIVATE_AUTHORITY_RESPONSE'), false);
    assert.deepEqual(record ? await readRecord(env, record.nonce) : await readIndex(env), before);
    assert.equal(env.guild.mutations.length, changes);
  }
});

test('a cancellation reserves its original card before a slow ACK so a later End Now cannot overtake it', async t => {
  const env = await prepared(t);
  const record = await publish(env);
  await handle(env, cardAction(env, record, 'enter'));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = await cancellation(env, record, { async deferReply(payload) {
    this.calls.push({ action: 'defer', payload }); await gate; this.deferred = true;
  } });
  const second = cardAction(env, record, 'end', admin);
  const cancelling = handle(env, first);
  const ending = handle(env, second);
  assert.equal(first.calls[0].action, 'defer'); assert.equal(second.calls[0].action, 'defer');
  release(); await Promise.all([cancelling, ending]);
  const saved = await readRecord(env, record.nonce);
  assert.equal(saved.status, 'cancelled');
  assert.equal(saved.finalInteractionId, first.id);
  assert.deepEqual(saved.winners, []);
  assert.equal(saved.entries[USER_ID].entered, true);
  assert.match(responseText(second), /saved result/);
});

test('cancellation crossing its deadline during source or authority reads completes the natural draw exactly once', async t => {
  for (const stage of ['source', 'authority']) {
    const env = await prepared(t);
    const record = await publish(env, { duration: '10m' });
    await handle(env, cardAction(env, record, 'enter'));
    env.time = record.endsAt - 1;
    const event = await cancellation(env, record);
    if (stage === 'source') env.guild.beforeFetchMessage = async id => { if (id === record.messageId) env.time = record.endsAt; };
    else env.guild.beforeAuthorityMember = async () => { env.time = record.endsAt; };
    await handle(env, event);
    const saved = await readRecord(env, record.nonce);
    assert.equal(saved.status, 'ended');
    assert.equal(saved.cancelReason, '');
    assert.deepEqual(saved.winners, [USER_ID]);
    assert.equal(saved.finalizedBy, BOT_ID); assert.equal(saved.finalInteractionId, null);
    assert.match(responseText(event), /deadline.*draw/);
    await run(env);
    assert.deepEqual(await readRecord(env, record.nonce), saved);
  }
});

test('already committed giveaway results recover without requiring a new administrator decision', async t => {
  const env = await prepared(t);
  const record = await publish(env);
  await handle(env, cardAction(env, record, 'enter'));
  env.guild.loseEditResponseOnce = true;
  await handle(env, cardAction(env, record, 'end', admin));
  const saved = await readRecord(env, record.nonce);
  assert.equal(saved.status, 'ended');
  env.guild.ownerId = USER_ID; env.guild.administrators.delete(ADMIN_ID);
  env.guild.authorityError = new Error('RECOVERY_MUST_NOT_REAUTHORIZE');
  const reads = env.guild.authorityReads.length;
  const event = cardAction(env, record, 'end', { ...admin, memberPermissions: new PermissionsBitField() });
  await handle(env, event);
  const recovered = await readRecord(env, record.nonce);
  assert.deepEqual(recovered.winners, saved.winners);
  assert.equal(recovered.finalInteractionId, saved.finalInteractionId);
  assert.equal(recovered.renderedRevision, recovered.revision);
  assert.equal(env.guild.authorityReads.length, reads);
});

test('a fresh creation modal never waits for a preceding administrator network read and supersedes it safely', { timeout: 5000 }, async t => {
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

test('a cancellation superseded during authority verification leaves the newer form and giveaway intact', async t => {
  const env = await prepared(t);
  const record = await publish(env);
  const event = await cancellation(env, record);
  let replacement;
  env.guild.beforeAuthorityMember = async () => { replacement = await cancellation(env, record); };
  await handle(env, event);
  assert.ok(replacement); assert.notEqual(replacement.customId, event.customId);
  assert.match(responseText(event), /invalid, expired or already used/);
  assert.deepEqual(await readRecord(env, record.nonce), record);
});

test('a giveaway creation form that expires during authority verification cannot create a late record', async t => {
  const env = await prepared(t);
  const event = submit(env, await openForm(env));
  env.guild.beforeAuthorityMember = async () => { env.time += 15 * 60_000; };
  await handle(env, event);
  assert.match(responseText(event), /expired/);
  assert.deepEqual((await readIndex(env)).records, {});
});

test('new giveaway actions recheck public visibility and original cards after the authority lookup', async t => {
  for (const action of ['create', 'end', 'cancel']) for (const change of ['private', 'deleted']) {
    const env = await prepared(t);
    const record = action === 'create' ? null : await publish(env);
    const event = action === 'create' ? submit(env, await openForm(env))
      : action === 'end' ? cardAction(env, record, 'end', admin) : await cancellation(env, record);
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
      assert.equal(saved.status, 'open'); assert.deepEqual(saved.winners, []);
      assert.equal(saved.finalInteractionId, null);
      assert.equal(saved.unavailable, change === 'deleted');
      if (change === 'private') assert.deepEqual(saved, before);
    }
    assert.equal(env.guild.mutations.length, changes);
  }
});

async function changeGiveawaySurface(env, change) {
  if (change === 'private') env.guild.roles.everyone.permissions.remove(P.ViewChannel);
  else if (change === 'deleted') env.guild.channels.cache.delete(CHANNEL_ID);
  else {
    const file = path.join(env.dataDir, 'server-layout.json');
    const layout = JSON.parse(await fs.readFile(file, 'utf8'));
    layout.channelIds.giveaways = OTHER_CHANNEL_ID;
    await fs.writeFile(file, JSON.stringify(layout));
  }
}
async function restoreGiveawaySurface(env) {
  env.guild.roles.everyone.permissions.add(P.ViewChannel);
  env.guild.channels.cache.set(CHANNEL_ID, env.guild.channel);
  const file = path.join(env.dataDir, 'server-layout.json');
  const layout = JSON.parse(await fs.readFile(file, 'utf8'));
  layout.channelIds.giveaways = CHANNEL_ID;
  await fs.writeFile(file, JSON.stringify(layout));
}

test('giveaway decisions reject channel changes during their final message read', async t => {
  for (const action of ['create', 'enter', 'end', 'cancel']) for (const change of ['private', 'deleted', 'moved']) {
    await t.test(action + '/' + change, async subtest => {
      const env = await prepared(subtest);
      const record = action === 'create' ? null : await publish(env);
      if (['end', 'cancel'].includes(action)) await handle(env, cardAction(env, record, 'enter'));
      const event = action === 'create' ? submit(env, await openForm(env))
        : action === 'cancel' ? await cancellation(env, record) : cardAction(env, record, action, action === 'end' ? admin : {});
      const before = record ? await readRecord(env, record.nonce) : await readIndex(env);
      let reads = 0;
      env.guild.beforeFetchMessage = async id => {
        if (id === event.message.id && ++reads === (action === 'enter' ? 1 : 2)) await changeGiveawaySurface(env, change);
      };
      const mutations = env.guild.mutations.length;
      await handle(env, event);
      if (record) assert.deepEqual(await readRecord(env, record.nonce), before);
      else assert.deepEqual((await readIndex(env)).records, before.records);
      assert.equal(env.guild.mutations.length, mutations);
      assert.doesNotMatch(responseText(event), /You are entered|giveaway is ready|has ended|was cancelled with/);
    });
  }
});

test('giveaway decisions notice a known privacy change during their final local form or capacity read', async t => {
  for (const action of ['create', 'cancel']) await t.test(action, async subtest => {
    const env = await prepared(subtest);
    const record = action === 'cancel' ? await publish(env) : null;
    const event = action === 'create' ? submit(env, await openForm(env)) : await cancellation(env, record);
    const before = record ? await readRecord(env, record.nonce) : await readIndex(env);
    let changed = false;
    if (action === 'create') {
      const directory = path.join(env.dataDir, 'giveaways', 'items');
      await fs.mkdir(directory, { recursive: true });
      const original = fs.opendir;
      subtest.mock.method(fs, 'opendir', async (...args) => {
        const handle = await original(...args);
        if (!changed && args[0] === directory) { changed = true; await changeGiveawaySurface(env, 'private'); }
        return handle;
      });
    } else {
      const filename = path.join(env.dataDir, 'giveaways', 'forms', ADMIN_ID + '.json');
      const original = fs.readFile;
      let reads = 0;
      subtest.mock.method(fs, 'readFile', async (...args) => {
        const bytes = await original(...args);
        if (args[0] === filename && ++reads === 2) { changed = true; await changeGiveawaySurface(env, 'private'); }
        return bytes;
      });
    }
    await handle(env, event);
    assert.equal(changed, true);
    if (record) assert.deepEqual(await readRecord(env, record.nonce), before);
    else assert.deepEqual((await readIndex(env)).records, before.records);
    const form = JSON.parse(await fs.readFile(path.join(env.dataDir, 'giveaways', 'forms', ADMIN_ID + '.json'), 'utf8'));
    assert.equal(form.usedAt, null);
  });
});

test('giveaway public edits recheck the channel after a durable entry or draw and recover without the hub', async t => {
  for (const action of ['enter', 'end', 'cancel']) for (const change of ['private', 'deleted', 'moved']) {
    await t.test(action + '/' + change, async subtest => {
      const env = await prepared(subtest);
      const record = await publish(env);
      if (action !== 'enter') await handle(env, cardAction(env, record, 'enter'));
      const before = await readRecord(env, record.nonce);
      const event = action === 'cancel' ? await cancellation(env, record) : cardAction(env, record, action, action === 'end' ? admin : {});
      const filename = path.join(env.dataDir, 'giveaways', 'items', record.nonce + '.json');
      const originalRename = fs.rename;
      let changed = false;
      subtest.mock.method(fs, 'rename', async (from, to) => {
        const candidate = to === filename ? JSON.parse(await fs.readFile(from, 'utf8')) : null;
        await originalRename(from, to);
        if (!changed && candidate && candidate.revision > before.revision) {
          changed = true; await changeGiveawaySurface(env, change);
        }
      });
      const mutations = env.guild.mutations.length;
      await handle(env, event);
      assert.equal(changed, true);
      const saved = await readRecord(env, record.nonce);
      assert.equal(saved.entries[USER_ID].entered, true);
      assert.equal(saved.status, action === 'enter' ? 'open' : action === 'end' ? 'ended' : 'cancelled');
      assert.deepEqual(saved.winners, action === 'end' ? [USER_ID] : []);
      assert.ok(saved.renderedRevision < saved.revision);
      assert.equal(env.guild.mutations.length, mutations);
      assert.equal((await readIndex(env)).active[record.nonce], true);
      await restoreGiveawaySurface(env);
      env.guild.channel.messages.cache.delete(record.sourceMessageId);
      env.guild.authorityError = new Error('Already durable outcomes require no new administrator decision.');
      await run(env);
      const recovered = await readRecord(env, record.nonce);
      assert.equal(recovered.renderedRevision, recovered.revision);
      assert.deepEqual(recovered.winners, saved.winners);
      assert.equal(recovered.finalInteractionId, saved.finalInteractionId);
      assert.equal(sends(env).length, 2);
    });
  }
});

test('giveaway first sends recheck the channel after their durable attempt marker and retire only unsent attempts', async t => {
  for (const change of ['private', 'deleted', 'moved']) await t.test(change, async subtest => {
    const env = await prepared(subtest);
    const id = await openForm(env);
    const filename = path.join(env.dataDir, 'giveaways', 'items', id + '.json');
    const originalRename = fs.rename;
    let changed = false;
    subtest.mock.method(fs, 'rename', async (from, to) => {
      const candidate = to === filename ? JSON.parse(await fs.readFile(from, 'utf8')) : null;
      await originalRename(from, to);
      if (!changed && candidate?.messageAttempted && !candidate.messageId) {
        changed = true; await changeGiveawaySurface(env, change);
      }
    });
    await handle(env, submit(env, id));
    assert.equal(changed, true);
    const saved = await readRecord(env, id);
    assert.equal(saved.messageId, null);
    assert.equal(saved.messageAttempted, false);
    assert.equal(saved.status, 'open');
    assert.equal((await readIndex(env)).active[id], true);
    assert.equal(sends(env).length, 1);
    await restoreGiveawaySurface(env);
    env.guild.channel.messages.cache.delete(saved.sourceMessageId);
    await run(env);
    assert.ok((await readRecord(env, id)).messageId);
    assert.equal(sends(env).length, 2);
  });
});

test('a giveaway deadline crossed while saving its first-send marker never posts a late entry card', async t => {
  const env = await prepared(t);
  const id = await openForm(env);
  const filename = path.join(env.dataDir, 'giveaways', 'items', id + '.json');
  const originalRename = fs.rename;
  let crossed = false;
  t.mock.method(fs, 'rename', async (from, to) => {
    const candidate = to === filename ? JSON.parse(await fs.readFile(from, 'utf8')) : null;
    await originalRename(from, to);
    if (!crossed && candidate?.messageAttempted && !candidate.messageId) {
      crossed = true; env.time = candidate.endsAt;
    }
  });
  const event = submit(env, id, { values: { duration: '10m' } });
  await handle(env, event);
  const saved = await readRecord(env, id);
  assert.equal(crossed, true);
  assert.equal(saved.messageId, null);
  assert.equal(saved.messageAttempted, false);
  assert.equal(saved.status, 'cancelled');
  assert.match(saved.cancelReason, /Publishing did not complete/);
  assert.deepEqual(saved.winners, []);
  assert.equal(sends(env).length, 1);
  assert.equal((await readIndex(env)).active[id], undefined);
  assert.doesNotMatch(responseText(event), /Members can enter|giveaway is ready/);
  assert.match(responseText(event), /closed/);
  await run(env);
  assert.deepEqual(await readRecord(env, id), saved);
  assert.equal(sends(env).length, 1);
});

test('an uncertain giveaway POST stays pending when privacy changes and reconciles without another send', async t => {
  const env = await prepared(t);
  const id = await openForm(env);
  const originalSend = env.guild.channel.send;
  env.guild.loseSendResponseOnce = true;
  env.guild.channel.send = async payload => {
    try { return await originalSend(payload); }
    finally { await changeGiveawaySurface(env, 'private'); }
  };
  await handle(env, submit(env, id));
  const uncertain = await readRecord(env, id);
  assert.equal(uncertain.messageId, null);
  assert.equal(uncertain.messageAttempted, true);
  assert.equal(sends(env).length, 2);
  await run(env);
  assert.equal((await readRecord(env, id)).messageAttempted, true);
  assert.equal(sends(env).length, 2);
  env.guild.channel.send = originalSend;
  await restoreGiveawaySurface(env);
  env.guild.channel.messages.cache.delete(uncertain.sourceMessageId);
  await run(env);
  assert.ok((await readRecord(env, id)).messageId);
  assert.equal(sends(env).length, 2);
});

test('new giveaway administrator decisions reject authority invalidated after their last remote authorization', async t => {
  for (const action of ['create', 'end', 'cancel']) for (const stage of ['message', 'surface', 'local']) {
    if (action === 'end' && stage === 'local') continue;
    await t.test(action + '/' + stage, async subtest => {
      const env = await prepared(subtest);
      const record = action === 'create' ? null : await publish(env);
      const event = action === 'create' ? submit(env, await openForm(env))
        : action === 'cancel' ? await cancellation(env, record) : cardAction(env, record, 'end', admin);
      const before = record ? await readRecord(env, record.nonce) : await readIndex(env);
      env.guild.authorityReads.length = 0;
      let revoked = false;
      const revoke = () => { revoked = true; env.guild.ownerId = USER_ID; env.guild.administrators.delete(ADMIN_ID); };
      if (stage === 'message') env.guild.beforeFetchMessage = async () => {
        if (env.guild.authorityReads.length === 3) revoke();
      };
      else if (stage === 'surface') {
        const fetch = env.guild.channels.fetch;
        let reads = 0;
        env.guild.channels.fetch = async (...args) => {
          const value = await fetch(...args);
          if (env.guild.authorityReads.length === 3 && ++reads === 2) revoke();
          return value;
        };
      } else if (action === 'create') {
        const directory = path.join(env.dataDir, 'giveaways', 'items');
        await fs.mkdir(directory, { recursive: true });
        const original = fs.opendir;
        subtest.mock.method(fs, 'opendir', async (...args) => {
          const handle = await original(...args);
          if (args[0] === directory) revoke();
          return handle;
        });
      } else {
        const filename = path.join(env.dataDir, 'giveaways', 'forms', ADMIN_ID + '.json');
        const original = fs.readFile;
        let reads = 0;
        subtest.mock.method(fs, 'readFile', async (...args) => {
          const value = await original(...args);
          if (args[0] === filename && ++reads === 2) revoke();
          return value;
        });
      }
      const mutations = env.guild.mutations.length;
      await handle(env, event);
      assert.equal(revoked, true);
      assert.equal(env.guild.mutations.length, mutations);
      if (record) assert.deepEqual(await readRecord(env, record.nonce), before);
      else assert.deepEqual((await readIndex(env)).records, before.records);
      assert.match(responseText(event), /administrator/);
      assert.doesNotMatch(responseText(event), /giveaway is ready|has ended|was cancelled with/);
      assert.equal(env.guild.authorityReads.length, 3, 'The final validity check must not start another REST round.');
    });
  }
});

function sdkGiveawaySurface(env, t) {
  const client = new Client({ intents: [] });
  const user = { id: BOT_ID, username: 'SyntheticBot', discriminator: '0', bot: true, avatar: null };
  client.user = client.users._add(user);
  const guild = client.guilds._add({ id: GUILD_ID, name: 'Synthetic server', owner_id: ADMIN_ID,
    channels: [], emojis: [], roles: [{ id: GUILD_ID, name: '@everyone', position: 0, managed: false,
      permissions: String(P.ViewChannel | P.SendMessages | P.ReadMessageHistory) }], features: [] });
  guild.members._add({ user, roles: [], joined_at: '2026-01-01T00:00:00Z' });
  const data = { id: CHANNEL_ID, guild_id: GUILD_ID, type: ChannelType.GuildText, name: 'giveaways',
    parent_id: null, permission_overwrites: [] };
  const channel = client.channels._add(data, guild);
  const prior = env.guild.channel;
  for (const [id, message] of prior.messages.cache) channel.messages.cache.set(id, message);
  channel.messages.fetch = prior.messages.fetch;
  channel.send = prior.send;
  env.guild.channel = channel;
  env.guild.roles.everyone = guild.roles.everyone;
  env.guild.members.me = guild.members.me;
  env.guild.channels.cache = guild.channels.cache;
  t.after(() => client.destroy());
  return {
    invalidate(kind) {
      if (kind === 'removed') client.actions.ChannelDelete.handle({ id: CHANNEL_ID });
      else {
        // A type update replaces the native SDK instance. A subsequent privacy
        // update patches only that replacement, leaving the held object public.
        client.actions.ChannelUpdate.handle({ ...data, type: ChannelType.GuildAnnouncement });
        client.actions.ChannelUpdate.handle({ ...data, type: ChannelType.GuildAnnouncement,
          permission_overwrites: [{ id: GUILD_ID, type: 0, allow: '0', deny: String(P.ViewChannel) }] });
      }
      assert.equal(channel.permissionsFor(guild.roles.everyone).has(P.ViewChannel), true);
      assert.notEqual(guild.channels.cache.get(CHANNEL_ID), channel);
    },
  };
}

test('prepared giveaway surfaces reject real SDK channel replacement or removal during final local reads', async t => {
  for (const action of ['create', 'cancel']) for (const kind of ['replaced', 'removed']) {
    await t.test(action + '/' + kind, async subtest => {
      const env = await prepared(subtest);
      const record = action === 'create' ? null : await publish(env);
      const sdk = sdkGiveawaySurface(env, subtest);
      const event = action === 'create' ? submit(env, await openForm(env)) : await cancellation(env, record);
      const before = record ? await readRecord(env, record.nonce) : await readIndex(env);
      let invalidated = false;
      const invalidate = () => { if (!invalidated) { invalidated = true; sdk.invalidate(kind); } };
      if (action === 'create') {
        const directory = path.join(env.dataDir, 'giveaways', 'items');
        await fs.mkdir(directory, { recursive: true });
        const original = fs.opendir;
        subtest.mock.method(fs, 'opendir', async (...args) => {
          const handle = await original(...args);
          if (args[0] === directory) invalidate();
          return handle;
        });
      } else {
        const filename = path.join(env.dataDir, 'giveaways', 'forms', ADMIN_ID + '.json');
        const original = fs.readFile;
        let reads = 0;
        subtest.mock.method(fs, 'readFile', async (...args) => {
          const value = await original(...args);
          if (args[0] === filename && ++reads === 2) invalidate();
          return value;
        });
      }
      const mutations = env.guild.mutations.length;
      await handle(env, event);
      assert.equal(invalidated, true);
      if (record) assert.deepEqual(await readRecord(env, record.nonce), before);
      else assert.deepEqual((await readIndex(env)).records, before.records);
      assert.equal(env.guild.mutations.length, mutations);
    });
  }
});

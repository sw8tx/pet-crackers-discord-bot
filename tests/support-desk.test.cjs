'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  Collection, ChannelType, ComponentType, MessageFlags, MessageFlagsBitField,
  PermissionsBitField, PermissionFlagsBits: P, OverwriteType, ModalSubmitFields, createComponentBuilder,
} = require('../bot/node_modules/discord.js');
const { provisionSupportDesk, handleSupportInteraction } = require('../bot/support-desk.cjs');
const { buildSupportPanel, buildSupportModal, buildSupportTicket, buildSupportHelp, SUPPORT_IDS: IDS,
  SUPPORT_AREAS: AREAS, SUPPORT_LIMITS: LIMITS } = require('../bot/support-content.cjs');

const GUILD_ID = '100000000000000001';
const OTHER_GUILD_ID = '100000000000000002';
const SOURCE_ID = '200000000000000011';
const BOT_ID = '300000000000000001';
const USER_ID = '300000000000000002';
const OTHER_USER_ID = '300000000000000003';
const SECOND_ADMIN_ID = '300000000000000004';
const ALL_PERMISSIONS = [P.ViewChannel, P.ReadMessageHistory, P.SendMessages, P.AttachFiles, P.EmbedLinks,
  P.ManageChannels, P.ManageRoles, P.AddReactions, P.CreatePublicThreads, P.CreatePrivateThreads, P.SendMessagesInThreads];
const clone = value => JSON.parse(JSON.stringify(value));

function messageText(payload) {
  let text = payload.content || '';
  function walk(component) {
    text += '\n' + (component.content || '');
    for (const child of component.components || []) walk(child);
    if (component.accessory) walk(component.accessory);
  }
  for (const component of payload.components || []) walk(component);
  return text;
}
function validateV2(payload) {
  assert.ok(Number(payload.flags) & MessageFlags.IsComponentsV2);
  assert.equal(payload.content, undefined);
  assert.equal(payload.embeds, undefined);
  assert.deepEqual(payload.allowedMentions.parse, []);
  for (const component of payload.components) createComponentBuilder(component).toJSON();
}

function makeBaseGuild(id = GUILD_ID) {
  const channels = new Collection();
  const me = { id: BOT_ID, permissions: new PermissionsBitField(ALL_PERMISSIONS) };
  const everyone = { id, permissions: new PermissionsBitField([P.ViewChannel, P.ReadMessageHistory, P.SendMessages, P.SendMessagesInThreads]) };
  let nextChannel = 200000000000000100n;
  let nextMessage = 400000000000000000n;
  const guild = {
    id, available: true, mutations: [], roles: { everyone, cache: new Collection([[id, everyone]]) },
    members: { me, fetchMe: async () => me, fetch: async userId => ({ id: userId, permissions: new PermissionsBitField() }) },
    emojis: { cache: new Collection() },
  };
  function overwrites(raw = []) {
    return new Collection(raw.map(item => [item.id, {
      id: item.id, type: item.type ?? (item.id === id ? 0 : 1),
      allow: new PermissionsBitField(item.allow || 0n), deny: new PermissionsBitField(item.deny || 0n),
    }]));
  }
  guild.addChannel = options => {
    const channelId = options.id || (++nextChannel).toString();
    const parentId = options.parentId ?? options.parent?.id ?? options.parent ?? null;
    const messages = new Collection();
    const channel = {
      id: channelId, guildId: id, guild, name: options.name, type: options.type ?? ChannelType.GuildText,
      topic: options.topic ?? null, parentId, parent: parentId ? channels.get(parentId) : null,
      flags: { bitfield: 0n }, viewable: true, manageable: true,
      isTextBased: () => (options.type ?? ChannelType.GuildText) !== ChannelType.GuildCategory,
      isSendable: () => (options.type ?? ChannelType.GuildText) !== ChannelType.GuildCategory,
      permissionOverwrites: { cache: overwrites(options.permissionOverwrites) },
      permissionsFor(subject) {
        const subjectId = typeof subject === 'string' ? subject : subject?.id;
        if (subject?.permissions?.has(P.Administrator)) return new PermissionsBitField(P.Administrator);
        let bits = subjectId === BOT_ID ? me.permissions.bitfield : everyone.permissions.bitfield;
        for (const overwriteId of [id, subjectId]) {
          const entry = this.permissionOverwrites.cache.get(overwriteId);
          if (entry) bits = (bits & ~entry.deny.bitfield) | entry.allow.bitfield;
        }
        return new PermissionsBitField(bits);
      },
      async edit(edit) {
        guild.ioGuard?.();
        await guild.beforeChannelEdit?.(channel, edit);
        guild.mutations.push({ method: 'channel.edit', id: channelId, options: edit });
        if (guild.rejectChannelEditOnce) {
          const error = guild.rejectChannelEditOnce;
          guild.rejectChannelEditOnce = null;
          throw error;
        }
        for (const key of ['name', 'topic']) if (Object.hasOwn(edit, key)) channel[key] = edit[key];
        if (Object.hasOwn(edit, 'permissionOverwrites')) channel.permissionOverwrites.cache = overwrites(edit.permissionOverwrites);
        if (Object.hasOwn(edit, 'parent')) {
          channel.parentId = edit.parent?.id ?? edit.parent;
          channel.parent = channels.get(channel.parentId);
        }
        if (guild.loseChannelEditResponseOnce) {
          guild.loseChannelEditResponseOnce = false;
          throw Object.assign(new Error('Lost successful permission edit response.'), { code: 'ECONNRESET' });
        }
        return channel;
      },
      delete() { throw new Error('Support tickets must be archived, never deleted.'); },
    };
    channel.permissionOverwrites.set = async raw => channel.edit({ permissionOverwrites: raw });
    channel.permissionOverwrites.edit = async (target, changes, editOptions) => {
      assert.equal(editOptions?.type, OverwriteType.Member, 'Archiving a support ticket must identify its uncached opener as a member overwrite.');
      const targetId = target?.id ?? target;
      const previous = channel.permissionOverwrites.cache.get(targetId);
      const current = { id: targetId, type: previous?.type ?? 1,
        allow: new PermissionsBitField(previous?.allow.bitfield ?? 0n), deny: new PermissionsBitField(previous?.deny.bitfield ?? 0n) };
      for (const [permission, value] of Object.entries(changes)) {
        const bit = P[permission];
        if (value === true) { current.allow.add(bit); current.deny.remove(bit); }
        else if (value === false) { current.allow.remove(bit); current.deny.add(bit); }
        else { current.allow.remove(bit); current.deny.remove(bit); }
      }
      const updated = new Collection(channel.permissionOverwrites.cache);
      updated.set(targetId, current);
      return channel.edit({ permissionOverwrites: [...updated.values()] });
    };
    channel.addMessage = (payload, authorId = BOT_ID) => {
      const message = {
        id: (++nextMessage).toString(), guildId: id, channelId, guild, channel,
        author: { id: authorId, bot: true }, webhookId: null,
        nonce: payload.nonce, createdTimestamp: Date.now(), flags: new MessageFlagsBitField(payload.flags || 0),
        components: clone(payload.components || []), content: payload.content || '',
        attachments: new Collection((payload.files || []).map((file, index) => {
          const attachmentId = String(600000000000000100n + BigInt(index));
          return [attachmentId, { id: attachmentId, name: file.name, size: file.attachment.length }];
        })),
        async edit(edit) {
          guild.ioGuard?.();
          await guild.beforeMessageEdit?.(message, edit);
          assert.equal(authorId, BOT_ID);
          validateV2(edit);
          guild.mutations.push({ method: 'message.edit', channelId, id: message.id, payload: edit });
          if (guild.rejectMessageEditOnce) {
            const error = guild.rejectMessageEditOnce;
            guild.rejectMessageEditOnce = null;
            throw error;
          }
          message.components = clone(edit.components);
          message.flags = new MessageFlagsBitField(edit.flags);
          if (Array.isArray(edit.attachments)) {
            const retained = new Set(edit.attachments.map(item => item.id));
            message.attachments = message.attachments.filter((_, attachmentId) => retained.has(attachmentId));
          }
          if (guild.loseMessageEditResponseOnce) {
            guild.loseMessageEditResponseOnce = false;
            throw Object.assign(new Error('Lost successful message edit response.'), { code: 'ECONNRESET' });
          }
          return message;
        },
        delete() { throw new Error('Support messages must not be deleted.'); },
      };
      messages.set(message.id, message);
      return message;
    };
    channel.messages = {
      cache: messages,
      async fetch(options) {
        guild.ioGuard?.();
        if (channel.historyError) throw channel.historyError;
        const messageId = typeof options === 'string' ? options : options?.message;
        if (messageId) {
          if (!messages.has(messageId)) throw Object.assign(new Error('Unknown Message'), { code: 10008, status: 404 });
          return messages.get(messageId);
        }
        const rows = [...messages.values()].filter(message => !options?.before || BigInt(message.id) < BigInt(options.before));
        rows.sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1);
        return new Collection(rows.slice(0, options?.limit || 100).map(message => [message.id, message]));
      },
    };
    channel.send = async payload => {
      guild.ioGuard?.();
      validateV2(payload);
      assert.equal(payload.enforceNonce, true);
      assert.match(payload.nonce, /^[a-f0-9]{24}$/);
      for (const file of payload.files || []) assert.ok(Buffer.isBuffer(file.attachment), 'Reupload verified bytes; do not make Discord retrieve an external URL.');
      guild.mutations.push({ method: 'send', channelId, payload });
      if (channelId !== SOURCE_ID && guild.rejectSummaryOnce) {
        const error = guild.rejectSummaryOnce;
        guild.rejectSummaryOnce = null;
        throw error;
      }
      const message = channel.addMessage(payload);
      const lost = channelId === SOURCE_ID ? guild.losePanelResponseOnce : guild.loseSummaryResponseOnce;
      if (lost) {
        if (channelId === SOURCE_ID) guild.losePanelResponseOnce = false;
        else guild.loseSummaryResponseOnce = false;
        throw Object.assign(new Error('Lost successful send response.'), { code: 'ECONNRESET' });
      }
      return message;
    };
    channels.set(channelId, channel);
    return channel;
  };
  guild.channels = {
    cache: channels,
    async fetch(channelId) {
      guild.ioGuard?.();
      if (guild.channelFetchError) throw guild.channelFetchError;
      return channelId ? channels.get(channelId) || null : new Collection(channels);
    },
    async create(options) {
      guild.ioGuard?.();
      await guild.beforeCreate?.(options);
      guild.mutations.push({ method: 'channel.create', options });
      const rejectionKey = options.type === ChannelType.GuildCategory ? 'rejectCategoryOnce' : 'rejectTicketOnce';
      if (guild[rejectionKey]) {
        const error = guild[rejectionKey];
        guild[rejectionKey] = null;
        throw error;
      }
      const channel = guild.addChannel(options);
      if ((options.type === ChannelType.GuildCategory && guild.loseCategoryResponseOnce) ||
          (options.type !== ChannelType.GuildCategory && guild.loseChannelResponseOnce)) {
        guild.loseCategoryResponseOnce = false;
        guild.loseChannelResponseOnce = false;
        throw Object.assign(new Error('Lost successful channel-create response.'), { code: 'ECONNRESET' });
      }
      return channel;
    },
  };
  guild.source = guild.addChannel({ id: SOURCE_ID, name: 'support' });
  return guild;
}

function makeClient(guilds) {
  const client = { user: { id: BOT_ID }, token: 'test-token-never-send-to-cdn', guilds: { cache: new Collection(guilds.map(guild => [guild.id, guild])) } };
  for (const guild of guilds) guild.client = client;
  return client;
}

async function environment(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pet-crackers-support-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const guild = makeBaseGuild(); guild.ownerId = SECOND_ADMIN_ID;
  const env = { dataDir, guild, client: makeClient([guild]), time: Date.now(), nextInteraction: 700000000000000000n };
  await fs.writeFile(path.join(dataDir, 'server-layout.json'), JSON.stringify({ schema: 1, guildId: GUILD_ID,
    categoryIds: {}, channelIds: { support: SOURCE_ID }, completedVersion: null }));
  return env;
}
const options = env => ({ dataDir: env.dataDir, now: () => env.time });
const run = env => provisionSupportDesk(env.client, options(env));
const handle = (env, item) => handleSupportInteraction(item, options(env));
const readState = env => fs.readFile(path.join(env.dataDir, 'support-desk.json'), 'utf8').then(JSON.parse);
const readRecord = (env, id) => fs.readFile(path.join(env.dataDir, 'support-desk', 'tickets', id + '.json'), 'utf8').then(JSON.parse);
const saveState = (env, state) => fs.writeFile(path.join(env.dataDir, 'support-desk.json'), JSON.stringify(state));
const saveRecord = (env, record) => fs.writeFile(path.join(env.dataDir, 'support-desk', 'tickets', record.nonce + '.json'), JSON.stringify(record));
const creates = env => env.guild.mutations.filter(item => item.method === 'channel.create' && item.options.type === ChannelType.GuildText);
const sends = env => env.guild.mutations.filter(item => item.method === 'send');
const allText = item => item.calls.map(call => messageText(call.payload)).join('\n');
function interaction(env, customId, changes = {}) {
  const calls = [];
  return { id: (++env.nextInteraction).toString(), client: env.client, guildId: GUILD_ID, guild: env.guild,
    channelId: SOURCE_ID, channel: env.guild.source, user: { id: USER_ID }, memberPermissions: new PermissionsBitField(),
    message: env.guild.source.messages.cache.find(message => message.components.some(component => component.components?.some(child => child.custom_id === IDS.select))),
    customId, deferred: false, replied: false, calls, isButton: () => true, isModalSubmit: () => false, isStringSelectMenu: () => false,
    async showModal(modal) { assert.equal(this.deferred || this.replied, false); calls.push({ method: 'modal', payload: modal.toJSON() }); this.replied = true; },
    async deferReply(payload) { assert.ok(Number(payload.flags) & MessageFlags.Ephemeral); this.deferred = true; calls.push({ method: 'defer', payload }); },
    async editReply(payload) { assert.equal(this.deferred, true); assert.equal(Number(payload.flags) & MessageFlags.Ephemeral, 0); validateV2(payload); calls.push({ method: 'edit', payload }); this.replied = true; },
    async reply(payload) { assert.ok(Number(payload.flags) & MessageFlags.Ephemeral); validateV2(payload); calls.push({ method: 'reply', payload }); this.replied = true; },
    ...changes };
}
async function prepared(t) {
  const env = await environment(t); assert.equal((await run(env)).status, 'complete'); return env;
}
async function openForm(env, kind = 'general', userId = USER_ID) {
  const opening = interaction(env, IDS.select, { user: { id: userId }, values: [kind], isButton: () => false, isStringSelectMenu: () => true });
  await handle(env, opening);
  const modal = opening.calls.find(call => call.method === 'modal');
  assert.ok(modal, JSON.stringify(opening.calls)); return modal.payload.custom_id.slice(IDS.submit.length);
}
function submit(env, id, changes = {}) {
  const values = { subject: 'A private question', details: 'Please help me understand the game rules.', username: 'PetTester', ...changes.values };
  const components = Object.keys(LIMITS).map(key => ({ type: ComponentType.Label, component: { type: ComponentType.TextInput, customId: key, value: values[key] } }));
  return interaction(env, IDS.submit + id, { isButton: () => false, isModalSubmit: () => true,
    fields: new ModalSubmitFields(components), ...changes });
}
async function ticket(env, kind = 'general', userId = USER_ID) {
  const id = await openForm(env, kind, userId); const submission = submit(env, id, { user: { id: userId } });
  await handle(env, submission);
  const record = await readRecord(env, id); assert.equal(record.status, 'open', allText(submission)); return record;
}
const administrator = { user: { id: SECOND_ADMIN_ID }, memberPermissions: new PermissionsBitField([P.Administrator]) };
const secondAdmin = { user: { id: OTHER_USER_ID }, memberPermissions: new PermissionsBitField([P.Administrator]) };
function privateInteraction(env, record, action, changes = {}) {
  const channel = env.guild.channels.cache.get(record.channelId);
  return interaction(env, IDS[action] + record.nonce, { channelId: channel.id, channel, message: channel.messages.cache.get(record.messageId), ...changes });
}
async function close(env, record) {
  const click = privateInteraction(env, record, 'close'); await handle(env, click);
  const saved = await readRecord(env, record.nonce); assert.equal(saved.status, 'closed', allText(click)); return saved;
}
function latch() { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; }

test('real SDK emits a flat V2 support panel, genuine category select and bounded Label modals', () => {
  const panel = buildSupportPanel(); validateV2(panel);
  assert.equal(panel.components.some(component => component.type === ComponentType.Container), false);
  const menu = panel.components.find(component => component.components?.[0]?.type === ComponentType.StringSelect).components[0];
  assert.equal(menu.options.length, 4); assert.deepEqual(menu.options.map(item => item.value), Object.keys(AREAS));
  for (const kind of Object.keys(AREAS)) {
    const modal = buildSupportModal({ nonce: 'a'.repeat(24), kind }).toJSON();
    assert.equal(modal.components.length, 3);
    assert.ok(modal.components.every(component => component.type === ComponentType.Label && component.component.type === ComponentType.TextInput));
    assert.deepEqual(modal.components.map(component => component.component.max_length), [100, 1500, 20]);
    assert.equal(modal.components[2].component.required, false);
    const record = { nonce: 'a'.repeat(24), kind, userId: USER_ID, createdAt: Date.now(), status: 'open', assigneeId: SECOND_ADMIN_ID,
      subject: '@'.repeat(100), details: '_'.repeat(1500), username: '<'.repeat(20) };
    const card = buildSupportTicket(record, { emojiIds: { pc_ticket: '800000000000000001' } }); validateV2(card);
    assert.ok(messageText(card).length <= 4000);
    assert.match(messageText(card), /@\u200B/); assert.match(messageText(card), /\\_/);
  }
  validateV2(buildSupportHelp()); assert.match(messageText(panel), /inside your private channel after it opens/);
});

test('one support panel is independent of the application panel, idempotent and preserves manual deletion', async t => {
  const env = await environment(t);
  const existing = env.guild.source.addMessage({ flags: MessageFlags.IsComponentsV2, components: [{ type: ComponentType.TextDisplay, content: 'Existing applications panel' }] });
  assert.equal((await run(env)).status, 'complete');
  const state = await readState(env); assert.notEqual(state.messageId, existing.id); assert.equal(state.channelId, SOURCE_ID);
  const before = env.guild.mutations.length;
  assert.equal((await run(env)).status, 'complete'); assert.equal(env.guild.mutations.length, before);
  assert.equal(existing.components[0].content, 'Existing applications panel');
  env.guild.source.messages.cache.delete(state.messageId);
  assert.equal((await run(env)).code, 'MESSAGE_UNAVAILABLE'); assert.equal(env.guild.mutations.length, before);
});

test('native modal opens without network work and submission ACK precedes all Discord I/O', async t => {
  const env = await prepared(t);
  env.guild.ioGuard = () => { throw new Error('No network is permitted before showModal'); };
  const id = await openForm(env); delete env.guild.ioGuard;
  const form = (await readState(env)).forms[USER_ID];
  assert.equal(form.nonce, id); assert.equal(form.userId, USER_ID); assert.equal(form.channelId, SOURCE_ID);
  const submission = submit(env, id); env.guild.ioGuard = () => assert.equal(submission.deferred, true);
  await handle(env, submission); delete env.guild.ioGuard;
  assert.equal(submission.calls[0].method, 'defer'); assert.equal((await readRecord(env, id)).status, 'open', allText(submission));
  const replay = submit(env, id); await handle(env, replay); assert.match(allText(replay), /expired, used/); assert.equal(creates(env).length, 1);
});

test('nonce, actor, guild, source, TTL and all input limits are checked before private channel creation', async t => {
  const env = await prepared(t); const id = await openForm(env);
  for (const changes of [{ user: { id: OTHER_USER_ID } }, { guildId: OTHER_GUILD_ID }, { channelId: '200000000000000012' },
    { values: { subject: 'a'.repeat(101) } }, { values: { details: 'a'.repeat(1501) } }, { values: { username: 'a'.repeat(21) } }]) {
    const submitted = submit(env, id, changes); await handle(env, submitted); assert.match(allText(submitted), /expired, used/);
  }
  env.time += 16 * 60_000;
  const expired = submit(env, id); await handle(env, expired); assert.match(allText(expired), /expired/); assert.equal(creates(env).length, 0);
});

test('only opener and bot receive exact private overwrites; user fields never reach public messages', async t => {
  const env = await prepared(t); const id = await openForm(env, 'player_report');
  await handle(env, submit(env, id, { values: { subject: 'PRIVATE SUBJECT', details: 'PRIVATE DETAILS @everyone <@12345678901234567>', username: '' } }));
  const record = await readRecord(env, id); const state = await readState(env);
  assert.equal(record.status, 'open'); assert.equal(record.details, 'PRIVATE DETAILS @everyone <@12345678901234567>');
  const channel = env.guild.channels.cache.get(record.channelId); const category = env.guild.channels.cache.get(state.categoryId);
  assert.equal(category.name, 'Support Tickets'); assert.equal(category.permissionOverwrites.cache.size, 2);
  assert.equal(channel.permissionOverwrites.cache.size, 3); assert.equal(channel.permissionOverwrites.cache.get(USER_ID).type, OverwriteType.Member);
  assert.equal(channel.permissionsFor(env.guild.roles.everyone).has(P.ViewChannel), false);
  assert.equal(channel.permissionsFor(USER_ID).has(P.ViewChannel), true); assert.equal(channel.permissionsFor(USER_ID).has(P.CreatePrivateThreads), false);
  assert.equal(channel.permissionsFor(OTHER_USER_ID).has(P.ViewChannel), false);
  assert.equal(messageText(env.guild.source.messages.cache.get(state.messageId)).includes('PRIVATE'), false);
  assert.match(messageText(channel.messages.cache.get(record.messageId)), /@\u200Beveryone/);
  assert.deepEqual(Object.keys(state.active), [USER_ID]); assert.equal(state.ticketCount, 1);
});

test('concurrent submissions reserve exactly one active support ticket, separately from applications and bugs', async t => {
  const env = await prepared(t);
  await fs.writeFile(path.join(env.dataDir, 'applications.json'), JSON.stringify({ active: { [USER_ID]: 'separate' } }));
  await fs.writeFile(path.join(env.dataDir, 'bug-reports.json'), JSON.stringify({ active: { [USER_ID]: 'separate' } }));
  const id = await openForm(env);
  await Promise.all([handle(env, submit(env, id)), handle(env, submit(env, id))]);
  assert.equal(creates(env).length, 1); assert.equal((await readRecord(env, id)).status, 'open'); assert.equal((await readState(env)).ticketCount, 1);
  const selection = interaction(env, IDS.select, { values: ['appeal'], isButton: () => false, isStringSelectMenu: () => true });
  await handle(env, selection); assert.match(allText(selection), /already have an active/); assert.equal(selection.calls.some(call => call.method === 'modal'), false);
});

test('lost successful category, ticket and summary creations recover exact IDs without duplicate posts', async t => {
  for (const fault of ['loseCategoryResponseOnce', 'loseChannelResponseOnce', 'loseSummaryResponseOnce']) {
    const env = await prepared(t); const id = await openForm(env); env.guild[fault] = true;
    await handle(env, submit(env, id)); assert.equal((await readRecord(env, id)).status, 'preparing');
    assert.equal((await run(env)).status, 'complete');
    const record = await readRecord(env, id); assert.equal(record.status, 'open'); assert.equal(creates(env).length, 1);
    assert.equal(env.guild.mutations.filter(item => item.method === 'channel.create' && item.options.type === ChannelType.GuildCategory).length, 1);
    assert.equal(sends(env).filter(item => item.channelId === record.channelId).length, 1);
  }
});

test('lost panel response recovers the original public panel before support state is initialized', async t => {
  const env = await environment(t); env.guild.losePanelResponseOnce = true;
  assert.equal((await run(env)).status, 'pending'); assert.equal((await run(env)).status, 'complete');
  assert.equal(sends(env).length, 1); assert.ok((await readState(env)).messageId);
});

test('claim is admin-only and release belongs to the assignee; another admin cannot take ownership', async t => {
  const env = await prepared(t); const record = await ticket(env);
  const denied = privateInteraction(env, record, 'claim'); await handle(env, denied); assert.match(allText(denied), /administrators/);
  assert.equal((await readRecord(env, record.nonce)).assigneeId, null);
  await handle(env, privateInteraction(env, record, 'claim', administrator)); assert.equal((await readRecord(env, record.nonce)).assigneeId, SECOND_ADMIN_ID);
  for (const action of ['claim', 'release']) {
    const click = privateInteraction(env, record, action, secondAdmin); await handle(env, click); assert.match(allText(click), /another administrator/);
  }
  await handle(env, privateInteraction(env, record, 'release', administrator)); assert.equal((await readRecord(env, record.nonce)).assigneeId, null);
  await handle(env, privateInteraction(env, record, 'claim', secondAdmin)); assert.equal((await readRecord(env, record.nonce)).assigneeId, OTHER_USER_ID);
});

test('close and reopen keep the same channel and all ordinary evidence messages, with explicit member overwrite', async t => {
  const env = await prepared(t); let record = await ticket(env, 'appeal');
  const channel = env.guild.channels.cache.get(record.channelId);
  const evidence = channel.addMessage({ content: 'Ordinary private evidence', files: [{ name: 'evidence.png', attachment: Buffer.from('file') }] }, USER_ID);
  const outsider = privateInteraction(env, record, 'close', { user: { id: OTHER_USER_ID } }); await handle(env, outsider);
  assert.match(allText(outsider), /Only the ticket opener/);
  record = await close(env, record); assert.equal(channel.permissionsFor(USER_ID).has(P.SendMessages), false);
  assert.equal(channel.permissionsFor(USER_ID).has(P.AttachFiles), false); assert.equal(channel.permissionsFor(USER_ID).has(P.ViewChannel), true);
  assert.equal((await readState(env)).active[USER_ID], undefined);
  const reopening = privateInteraction(env, record, 'reopen'); await handle(env, reopening);
  assert.equal((await readRecord(env, record.nonce)).status, 'open', allText(reopening)); assert.equal(channel.permissionsFor(USER_ID).has(P.SendMessages), true);
  assert.equal(channel.messages.cache.get(evidence.id), evidence); assert.equal(evidence.attachments.size, 1); assert.equal(creates(env).length, 1);
  await handle(env, privateInteraction(env, record, 'close', administrator)); assert.equal((await readRecord(env, record.nonce)).status, 'closed');
});

test('lost close/reopen permission responses reconcile without repeating an already applied mutation', async t => {
  const env = await prepared(t); let record = await ticket(env);
  env.guild.loseChannelEditResponseOnce = true; await handle(env, privateInteraction(env, record, 'close'));
  assert.equal((await readRecord(env, record.nonce)).status, 'closing'); assert.equal((await readState(env)).active[USER_ID], record.nonce);
  let count = env.guild.mutations.filter(item => item.method === 'channel.edit').length;
  assert.equal((await run(env)).status, 'complete'); assert.equal((await readRecord(env, record.nonce)).status, 'closed');
  assert.equal(env.guild.mutations.filter(item => item.method === 'channel.edit').length, count);
  env.guild.loseChannelEditResponseOnce = true; await handle(env, privateInteraction(env, record, 'reopen'));
  assert.equal((await readRecord(env, record.nonce)).status, 'reopening'); assert.equal((await readState(env)).pendingReopens[USER_ID].nonce, record.nonce);
  count = env.guild.mutations.filter(item => item.method === 'channel.edit').length;
  assert.equal((await run(env)).status, 'complete'); assert.equal((await readRecord(env, record.nonce)).status, 'open');
  assert.equal((await readState(env)).pendingReopens[USER_ID], undefined); assert.equal(env.guild.mutations.filter(item => item.method === 'channel.edit').length, count);
});

test('reopen durably reserves the active slot before permission I/O, blocking a simultaneous new submission', async t => {
  const env = await prepared(t); const old = await close(env, await ticket(env)); const newId = await openForm(env);
  const entered = latch(); const unblock = latch();
  env.guild.beforeChannelEdit = async () => { entered.release(); await unblock.promise; };
  const reopening = privateInteraction(env, old, 'reopen'); const pending = handle(env, reopening);
  await entered.promise;
  const state = await readState(env); assert.equal(state.active[USER_ID], old.nonce); assert.equal(state.pendingReopens[USER_ID].nonce, old.nonce);
  const submission = submit(env, newId); await handle(env, submission); assert.match(allText(submission), /Only one support ticket/);
  unblock.release(); await pending; delete env.guild.beforeChannelEdit;
  assert.equal((await readRecord(env, old.nonce)).status, 'open'); assert.equal(creates(env).length, 1);
});

test('a concurrent new ticket wins once durably reserved, so an older ticket cannot reopen', async t => {
  const env = await prepared(t); const old = await close(env, await ticket(env)); const newId = await openForm(env);
  const entered = latch(); const unblock = latch();
  env.guild.beforeCreate = async data => { if (data.type === ChannelType.GuildText) { entered.release(); await unblock.promise; } };
  const pending = handle(env, submit(env, newId)); await entered.promise;
  const reopening = privateInteraction(env, old, 'reopen'); await handle(env, reopening); assert.match(allText(reopening), /Only one support ticket/);
  unblock.release(); await pending; delete env.guild.beforeCreate;
  assert.equal((await readRecord(env, old.nonce)).status, 'closed'); assert.equal((await readState(env)).active[USER_ID], newId);
});

test('private actions ACK immediately even while an earlier operation holds the ticket lock', async t => {
  const env = await prepared(t); const record = await ticket(env);
  const entered = latch(); const unblock = latch();
  env.guild.beforeMessageEdit = async () => { entered.release(); await unblock.promise; };
  const first = privateInteraction(env, record, 'claim', administrator); const pending = handle(env, first); await entered.promise;
  const second = privateInteraction(env, record, 'close'); const secondPending = handle(env, second);
  assert.equal(second.deferred, true); assert.equal(second.calls[0].method, 'defer');
  unblock.release(); await Promise.all([pending, secondPending]); delete env.guild.beforeMessageEdit;
  assert.equal((await readRecord(env, record.nonce)).status, 'closed'); assert.equal((await readRecord(env, record.nonce)).assigneeId, SECOND_ADMIN_ID);
});

test('lost summary edits persist the claim and recover render on the next provision without a duplicate summary', async t => {
  const env = await prepared(t); const record = await ticket(env); env.guild.loseMessageEditResponseOnce = true;
  await handle(env, privateInteraction(env, record, 'claim', administrator));
  let saved = await readRecord(env, record.nonce); assert.equal(saved.assigneeId, SECOND_ADMIN_ID); assert.notEqual(saved.renderedRevision, saved.revision);
  assert.equal((await run(env)).status, 'complete'); saved = await readRecord(env, record.nonce); assert.equal(saved.renderedRevision, saved.revision);
  assert.equal(sends(env).filter(item => item.channelId === record.channelId).length, 1);
});

test('new process reads old tickets and finishes an intent persisted before the reopen record update', async t => {
  const env = await prepared(t); const record = await close(env, await ticket(env));
  const state = await readState(env); state.active[USER_ID] = record.nonce; state.latest[USER_ID] = record.nonce;
  state.pendingReopens[USER_ID] = { nonce: record.nonce, actorId: USER_ID, interactionId: (++env.nextInteraction).toString(), at: env.time };
  await saveState(env, state);
  const moduleId = require.resolve('../bot/support-desk.cjs'); delete require.cache[moduleId];
  const restarted = require(moduleId); assert.equal((await restarted.provisionSupportDesk(env.client, options(env))).status, 'complete');
  assert.equal((await readRecord(env, record.nonce)).status, 'open'); assert.equal((await readState(env)).pendingReopens[USER_ID], undefined);
  assert.equal(creates(env).length, 1); const mine = interaction(env, IDS.mine); await restarted.handleSupportInteraction(mine, options(env));
  assert.match(allText(mine), new RegExp(record.channelId));
});

test('completed reopen with leftover index intent settles before the following close and never reopens itself', async t => {
  const env = await prepared(t); const record = await ticket(env); const state = await readState(env);
  state.pendingReopens[USER_ID] = { nonce: record.nonce, actorId: USER_ID, interactionId: (++env.nextInteraction).toString(), at: env.time };
  await saveState(env, state); await close(env, record); assert.equal((await readState(env)).pendingReopens[USER_ID], undefined);
  assert.equal((await run(env)).status, 'complete'); assert.equal((await readRecord(env, record.nonce)).status, 'closed');
});

test('manual public panel deletion does not block a valid existing private close/reopen operation', async t => {
  const env = await prepared(t); const record = await ticket(env); const state = await readState(env);
  env.guild.source.messages.cache.delete(state.messageId); await close(env, record);
  await handle(env, privateInteraction(env, record, 'reopen')); assert.equal((await readRecord(env, record.nonce)).status, 'open');
  assert.equal((await run(env)).code, 'MESSAGE_UNAVAILABLE'); assert.equal(sends(env).filter(item => item.channelId === SOURCE_ID).length, 1);
});

test('deleting the public source channel preserves exact private close/reopen actions without replacing anything', async t => {
  const env = await prepared(t); let record = await ticket(env);
  const privateChannel = env.guild.channels.cache.get(record.channelId);
  const channelCount = env.guild.mutations.filter(item => item.method === 'channel.create').length;
  const sendCount = sends(env).length;
  env.guild.channels.cache.delete(SOURCE_ID);
  record = await close(env, record);
  assert.equal(privateChannel.permissionsFor(USER_ID).has(P.SendMessages), false);
  assert.equal((await readState(env)).active[USER_ID], undefined);
  const reopen = privateInteraction(env, record, 'reopen'); await handle(env, reopen);
  assert.equal((await readRecord(env, record.nonce)).status, 'open', allText(reopen));
  assert.equal(privateChannel.permissionsFor(USER_ID).has(P.SendMessages), true);
  assert.equal((await run(env)).code, 'SAVED_CHANNEL_UNAVAILABLE');
  assert.equal(env.guild.mutations.filter(item => item.method === 'channel.create').length, channelCount);
  assert.equal(sends(env).length, sendCount);
  // Public-source loss does not weaken the remaining privacy requirements.
  privateChannel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
  const before = env.guild.mutations.length;
  await handle(env, privateInteraction(env, record, 'close'));
  assert.equal((await readRecord(env, record.nonce)).status, 'open');
  assert.equal(env.guild.mutations.length, before);
});

test('a saved private transition finishes after source-channel deletion and a lost permission response', async t => {
  const env = await prepared(t); const record = await ticket(env);
  env.guild.channels.cache.delete(SOURCE_ID);
  env.guild.loseChannelEditResponseOnce = true;
  await handle(env, privateInteraction(env, record, 'close'));
  assert.equal((await readRecord(env, record.nonce)).status, 'closing');
  const edits = env.guild.mutations.filter(item => item.method === 'channel.edit').length;
  const result = await run(env);
  assert.equal(result.code, 'SAVED_CHANNEL_UNAVAILABLE', 'The missing public hub remains explicit.');
  assert.equal((await readRecord(env, record.nonce)).status, 'closed');
  assert.equal((await readState(env)).active[USER_ID], undefined);
  assert.equal(env.guild.mutations.filter(item => item.method === 'channel.edit').length, edits);
  assert.equal(creates(env).length, 1);
});

test('manual ticket/summary deletion and altered privacy never cause replacement channels or private-content leaks', async t => {
  for (const alteration of ['channel', 'summary', 'privacy']) {
    const env = await prepared(t); const record = await ticket(env); const channel = env.guild.channels.cache.get(record.channelId);
    const click = privateInteraction(env, record, 'close');
    if (alteration === 'channel') env.guild.channels.cache.delete(record.channelId);
    if (alteration === 'summary') channel.messages.cache.delete(record.messageId);
    if (alteration === 'privacy') channel.permissionOverwrites.cache.set(OTHER_USER_ID, { id: OTHER_USER_ID, type: 1, allow: new PermissionsBitField(P.ViewChannel), deny: new PermissionsBitField() });
    const before = env.guild.mutations.length; await handle(env, click); await run(env);
    assert.equal(env.guild.mutations.length, before); assert.equal((await readRecord(env, record.nonce)).status, 'open');
  }
});

test('wrong source message, foreign user and forged summary cannot mutate a private ticket', async t => {
  const env = await prepared(t); const record = await ticket(env); const channel = env.guild.channels.cache.get(record.channelId);
  const original = channel.messages.cache.get(record.messageId); const duplicate = channel.addMessage({ flags: MessageFlags.IsComponentsV2, components: original.components });
  const wrong = privateInteraction(env, record, 'close', { message: duplicate }); await handle(env, wrong); assert.match(allText(wrong), /expired, used/);
  const forged = privateInteraction(env, record, 'close', { message: { ...original, author: { id: OTHER_USER_ID } } });
  assert.equal(await handle(env, forged), false); assert.equal(forged.calls.length, 0);
  const foreign = privateInteraction(env, record, 'close', { guildId: OTHER_GUILD_ID }); await handle(env, foreign);
  assert.equal((await readRecord(env, record.nonce)).status, 'open');
});

test('same-name private category is never adopted without persisted ownership intent', async t => {
  const env = await prepared(t); env.guild.addChannel({ name: 'Support Tickets', type: ChannelType.GuildCategory });
  const id = await openForm(env); await handle(env, submit(env, id));
  assert.equal((await readRecord(env, id)).status, 'preparing'); assert.equal(creates(env).length, 0);
  assert.equal((await run(env)).code, 'SUPPORT_CHANNEL_CONFLICT');
});

test('corrupt/missing index with retained records fails closed instead of resetting support ownership', async t => {
  const env = await prepared(t); const record = await ticket(env); const before = env.guild.mutations.length;
  await fs.rm(path.join(env.dataDir, 'support-desk.json'));
  assert.equal((await run(env)).code, 'STATE_INVALID'); assert.equal(env.guild.mutations.length, before);
  assert.equal((await readRecord(env, record.nonce)).status, 'open');
});

test('bounded retained-ticket capacity preserves old records and rejects further creation', async t => {
  const env = await prepared(t); const old = await close(env, await ticket(env)); const id = await openForm(env);
  const state = await readState(env); state.ticketCount = 10000; await saveState(env, state);
  const submission = submit(env, id); await handle(env, submission); assert.match(allText(submission), /current capacity/);
  assert.equal(creates(env).length, 1); assert.equal((await readRecord(env, old.nonce)).status, 'closed');
});

test('a failed or uncertain initial acknowledgement never mutates a ticket or attempts a second ACK', async t => {
  for (const deferredFlag of [false, true]) {
    const env = await prepared(t); const record = await ticket(env); const before = env.guild.mutations.length;
    let ackCalls = 0;
    const click = privateInteraction(env, record, 'close', { async deferReply() {
      ackCalls++; this.deferred = deferredFlag; throw Object.assign(new Error('ACK response lost'), { code: 'ECONNRESET' });
    } });
    await handle(env, click); assert.equal(ackCalls, 1); assert.equal(click.calls.length, 0);
    assert.equal(env.guild.mutations.length, before); assert.equal((await readRecord(env, record.nonce)).status, 'open');
  }
});

test('uncertain support modal and existing-ticket responses never trigger a second initial reply', async t => {
  for (const repliedFlag of [false, true]) {
    const env = await prepared(t); const before = env.guild.mutations.length;
    const click = interaction(env, IDS.select, { values: ['general'], isButton: () => false, isStringSelectMenu: () => true,
      async showModal(modal) { this.calls.push({ method: 'modal', payload: modal.toJSON() }); this.replied = repliedFlag; throw new Error('Lost modal response'); } });
    await handle(env, click);
    assert.deepEqual(click.calls.map(call => call.method), ['modal']); assert.equal(env.guild.mutations.length, before);
    const id = (await readState(env)).forms[USER_ID].nonce;
    await handle(env, submit(env, id)); assert.equal((await readRecord(env, id)).status, 'open');
    const existing = interaction(env, IDS.select, { values: ['appeal'], isButton: () => false, isStringSelectMenu: () => true,
      async reply(payload) { this.calls.push({ method: 'reply', payload }); this.replied = repliedFlag; throw new Error('Lost existing-ticket response'); } });
    await handle(env, existing); assert.deepEqual(existing.calls.map(call => call.method), ['reply']);
    assert.equal((await readState(env)).active[USER_ID], id);
  }
});

test('support validation before an ACK attempt still sends one actionable private response', async t => {
  const env = await prepared(t); const before = env.guild.mutations.length;
  const click = interaction(env, IDS.select, { values: ['not_a_support_area'], isButton: () => false, isStringSelectMenu: () => true });
  await handle(env, click); assert.deepEqual(click.calls.map(call => call.method), ['reply']);
  assert.match(allText(click), /Choose a support area again/); assert.equal(env.guild.mutations.length, before);
});

test('unknown channel-create outcomes without an authoritative match are not blindly retried', async t => {
  const env = await prepared(t); const id = await openForm(env);
  env.guild.rejectTicketOnce = Object.assign(new Error('Unknown outcome before a response'), { code: 'ECONNRESET' });
  await handle(env, submit(env, id)); assert.equal((await readRecord(env, id)).channelAttempted, true);
  const count = creates(env).length;
  assert.equal((await run(env)).code, 'SUPPORT_CREATE_UNCERTAIN'); assert.equal(creates(env).length, count);
});


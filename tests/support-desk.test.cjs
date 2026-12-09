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
const { rescueSupportPanel } = require('../bot/support-panel-rescue.cjs');
const { buildSupportPanel, buildSupportModal, buildSupportTicket, buildSupportHelp, SUPPORT_IDS: IDS,
  SUPPORT_AREAS: AREAS, SUPPORT_LIMITS: LIMITS, ticketIds } = require('../bot/support-content.cjs');
const { SUPPORT_TICKET_UI_VERSION, SUPPORT_HISTORY_LIMIT, SUPPORT_RECORD_MAX_BYTES, appendSupportEvent } = require('../bot/support-workflow.cjs');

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
  everyone.guild = guild;
  guild.staff = new Set();
  guild.fetch = async () => { guild.ioGuard?.(); await guild.beforeGuildFetch?.(); return guild; };
  guild.roles.fetch = async () => { guild.ioGuard?.(); await guild.beforeRolesFetch?.(); return new Collection(guild.roles.cache); };
  guild.members.fetch = async request => {
    guild.ioGuard?.();
    assert.equal(request.force, true); assert.equal(request.cache, false);
    await guild.beforeMemberFetch?.(request.user);
    if (guild.memberFetchError) throw guild.memberFetchError;
    return { id: request.user, guild, user: { id: request.user, bot: false },
      permissions: new PermissionsBitField(guild.staff.has(request.user) ? [P.Administrator] : []) };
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
  const env = { dataDir, guild, client: makeClient([guild]), time: Date.now(), nextInteraction: 700000000000000000n,
    nextReply: 800000000000000000n };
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
  if (changes.memberPermissions?.has(P.Administrator)) env.guild.staff.add(changes.user?.id || USER_ID);
  return { id: (++env.nextInteraction).toString(), client: env.client, guildId: GUILD_ID, guild: env.guild,
    channelId: SOURCE_ID, channel: env.guild.source, user: { id: USER_ID }, memberPermissions: new PermissionsBitField(),
    message: env.guild.source.messages.cache.find(message => message.components.some(component => component.components?.some(child => child.custom_id === IDS.select))),
    customId, deferred: false, replied: false, calls, isButton: () => true, isModalSubmit: () => false, isStringSelectMenu: () => false,
    async showModal(modal) { assert.equal(this.deferred || this.replied, false); calls.push({ method: 'modal', payload: modal.toJSON() }); this.replied = true; },
    async deferReply(payload) { assert.ok(Number(payload.flags) & MessageFlags.Ephemeral); this.deferred = true; calls.push({ method: 'defer', payload }); },
    async deferUpdate() { this.deferred = true; calls.push({ method: 'deferUpdate', payload: {} }); },
    async editReply(payload) {
      assert.equal(this.deferred, true); assert.equal(Number(payload.flags) & MessageFlags.Ephemeral, 0); validateV2(payload);
      calls.push({ method: 'edit', payload });
      await env.beforeReplyEdit?.(this, payload);
      const updatingView = this.message?.flags?.has?.(MessageFlags.Ephemeral);
      const reply = updatingView ? this.message : this.responseMessage || {
        id: (++env.nextReply).toString(), guildId: this.guildId, channelId: this.channelId, author: { id: BOT_ID, bot: true },
        applicationId: BOT_ID, webhookId: BOT_ID, flags: new MessageFlagsBitField(MessageFlags.Ephemeral | MessageFlags.IsComponentsV2), components: [],
      };
      reply.components = clone(payload.components); this.responseMessage = reply;
      if (env.loseReplyEditResponseOnce) { env.loseReplyEditResponseOnce = false; throw new Error('Lost successful private reply edit'); }
      this.replied = true; return reply;
    },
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
async function followupModal(env, record, action, changes = {}) {
  const click = privateInteraction(env, record, action, changes); await handle(env, click);
  const modal = click.calls.find(call => call.method === 'modal'); assert.ok(modal, allText(click)); return modal.payload;
}
function noteSubmission(env, record, modal, text, changes = {}) {
  return privateInteraction(env, record, 'details', { customId: modal.custom_id, isButton: () => false, isModalSubmit: () => true,
    fields: new ModalSubmitFields([{ type: ComponentType.Label, component: { type: ComponentType.TextInput, customId: 'note', value: text } }]), ...changes });
}
async function addDetails(env, record, text, changes = {}) {
  const modal = await followupModal(env, record, 'details', changes); const submitted = noteSubmission(env, record, modal, text, changes);
  await handle(env, submitted); assert.match(allText(submitted), /details are saved/); return readRecord(env, record.nonce);
}
async function openHistory(env, record, changes = {}) {
  const click = privateInteraction(env, record, 'history', changes); await handle(env, click);
  const view = (await readState(env)).historyViews?.[click.user.id];
  assert.ok(view?.messageId, allText(click)); assert.equal(click.responseMessage?.id, view.messageId);
  return { view, message: click.responseMessage, click };
}
function copyReply(message) { return { ...message, components: clone(message.components), flags: new MessageFlagsBitField(message.flags.bitfield) }; }
function historyNavigation(env, saved, action, changes = {}) {
  return interaction(env, IDS[action] + saved.view.nonce, { user: { id: saved.view.userId }, channelId: saved.view.channelId,
    channel: env.guild.channels.cache.get(saved.view.channelId), message: saved.message, ...changes });
}
function legacySummary(message, id) {
  const expected = new Set(ticketIds(id, { legacy: true }));
  const controls = message.components.flatMap(component => component.components || []).filter(component => expected.has(component.custom_id));
  assert.equal(controls.length, 4);
  message.components = [{ type: ComponentType.TextDisplay, content: 'Legacy support request.' },
    { type: ComponentType.ActionRow, components: clone(controls) }];
}

test('real SDK emits a flat V2 support panel, genuine category select and bounded Label modals', () => {
  const panel = buildSupportPanel(); validateV2(panel);
  assert.equal(panel.components.some(component => component.type === ComponentType.Container), false);
  const menus = panel.components.filter(component => component.components?.[0]?.type === ComponentType.StringSelect).map(component => component.components[0]);
  assert.equal(menus.length, 3);
  assert.deepEqual(menus.map(menu => menu.custom_id), [IDS.select, IDS.ingame, IDS.team]);
  assert.deepEqual(menus.flatMap(menu => menu.options.map(item => item.value)), Object.keys(AREAS));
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
  validateV2(buildSupportHelp()); assert.match(messageText(panel), /private ticket/);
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

test('team dropdown opens a private staff-reviewed request without assigning a moderation role', async t => {
  const { buildApplicationPanel } = require('../bot/application-content.cjs');
  const env = await prepared(t);
  const oldSupport = (await readState(env)).messageId;
  const combined = env.guild.source.addMessage(buildApplicationPanel());
  const binding = { schema: 1, guildId: GUILD_ID, channelId: SOURCE_ID, messageId: combined.id };
  await fs.writeFile(path.join(env.dataDir, 'applications.json'), JSON.stringify(binding));
  await fs.writeFile(path.join(env.dataDir, 'applications-panel.json'), JSON.stringify(binding));
  assert.equal((await run(env)).status, 'complete');
  const pick = interaction(env, IDS.team, { message: combined, values: ['team_discord_mod'],
    isButton: () => false, isStringSelectMenu: () => true });
  await handle(env, pick);
  assert.ok(pick.calls.some(row => row.method === 'modal'), allText(pick));
  const form = (await readState(env)).forms[USER_ID];
  assert.equal(form.kind, 'team_discord_mod');
  const submitForm = submit(env, form.nonce, { message: combined });
  await handle(env, submitForm);
  const record = await readRecord(env, form.nonce);
  assert.equal(record.kind, 'team_discord_mod');
  assert.equal(record.status, 'open', allText(submitForm));
  assert.equal(record.sourceMessageId, oldSupport);
  assert.equal(env.guild.mutations.filter(row => row.method === 'role.create' || row.method === 'role.add').length, 0);
});

test('existing applications post exposes working Support/Ingame dropdowns without duplicate support panels', async t => {
  const { buildApplicationPanel } = require('../bot/application-content.cjs');
  const env = await prepared(t);
  const oldSupport = (await readState(env)).messageId;
  const combined = env.guild.source.addMessage(buildApplicationPanel());
  const binding = { schema: 1, guildId: GUILD_ID, channelId: SOURCE_ID, messageId: combined.id };
  await fs.writeFile(path.join(env.dataDir, 'applications.json'), JSON.stringify(binding));
  await fs.writeFile(path.join(env.dataDir, 'applications-panel.json'), JSON.stringify(binding));
  const result = await run(env);
  assert.equal(result.status, 'complete');
  const state = await readState(env);
  assert.equal(state.portalMessageId, combined.id);
  assert.equal(state.messageId, oldSupport, 'Canonical support record remains bound to its prior message.');
  assert.equal(sends(env).filter(row => row.channelId === SOURCE_ID).length, 1, 'No duplicate support posts.');

  const menu = interaction(env, IDS.ingame, { message: combined, values: ['game_bug'],
    isButton: () => false, isStringSelectMenu: () => true });
  await handle(env, menu);
  const modal = menu.calls.find(row => row.method === 'modal');
  assert.ok(modal, allText(menu));
  const saved = await readState(env);
  assert.equal(saved.forms[USER_ID].messageId, combined.id);
  const submitFromPortal = submit(env, saved.forms[USER_ID].nonce, { message: combined });
  await handle(env, submitFromPortal);
  const record = await readRecord(env, saved.forms[USER_ID].nonce);
  assert.equal(record.kind, 'game_bug');
  assert.equal(record.status, 'open', allText(submitFromPortal));
  assert.equal(record.sourceMessageId, oldSupport);
});

test('emoji-rich Support Desk replaces text in the same verified Discord message without repost', async t => {
  const env = await prepared(t);
  const old = (await readState(env)).messageId;
  const message = env.guild.source.messages.cache.get(old);
  const oldComponents = clone(message.components);
  // Preserve all six known controls while simulating the previous plain text.
  message.components[0].content = '🎟️ Pet Crackers Support Desk';
  const sent = sends(env).filter(row => row.channelId === SOURCE_ID).length;
  const first = await rescueSupportPanel(env.client, options(env));
  assert.equal(first.status, 'complete', JSON.stringify(first));
  assert.equal(first.posted, false);
  assert.equal(first.updated, true);
  assert.equal(first.messageId, old);
  assert.equal(sends(env).filter(row => row.channelId === SOURCE_ID).length, sent);
  assert.match(messageText(message), /Join the Team/);
  assert.match(messageText(message), /Need a hand/);
  assert.deepEqual(message.components, oldComponents, 'Existing content is restored with the same verified message ID.');
  const edited = env.guild.mutations.filter(row => row.method === 'message.edit' && row.channelId === SOURCE_ID).length;
  const again = await rescueSupportPanel(env.client, options(env));
  assert.equal(again.status, 'complete', JSON.stringify(again));
  assert.equal(again.updated, false);
  assert.equal(env.guild.mutations.filter(row => row.method === 'message.edit' && row.channelId === SOURCE_ID).length, edited);
});

test('explicit rescue publishes one real three-menu support panel after old post was deleted', async t => {
  const env = await prepared(t);
  const old = (await readState(env)).messageId;
  env.guild.source.messages.cache.delete(old);
  const before = sends(env).length;
  const result = await rescueSupportPanel(env.client, options(env));
  assert.equal(result.status, 'complete', JSON.stringify(result));
  assert.equal(result.posted, true);
  assert.ok(result.messageId && result.messageId !== old);
  assert.equal(sends(env).length, before + 1);
  const current = env.guild.source.messages.cache.get(result.messageId);
  const menus = current.components.flatMap(part => part.components || []).filter(part => part.type === ComponentType.StringSelect);
  assert.deepEqual(menus.map(part => part.placeholder), ['Support Options', 'Ingame Options', 'Join the Team']);
  assert.equal((await readState(env)).rescueMessageId, current.id);
  const click = interaction(env, IDS.team, { message: current, values: ['team_helper'],
    isButton: () => false, isStringSelectMenu: () => true });
  await handle(env, click);
  assert.ok(click.calls.some(call => call.method === 'modal'), allText(click));
  const form = (await readState(env)).forms[USER_ID];
  const submitForm = submit(env, form.nonce, { message: current });
  await handle(env, submitForm);
  const record = await readRecord(env, form.nonce);
  assert.equal(record.kind, 'team_helper');
  assert.equal(record.status, 'open', allText(submitForm));
  assert.equal((await rescueSupportPanel(env.client, options(env))).status, 'complete');
  assert.equal(sends(env).filter(row => row.channelId === SOURCE_ID).length, before + 1,
    'Private ticket summaries must not count as another public panel post.');
});

test('explicit rescue reuses an existing exact bot-owned support panel without posting', async t => {
  const env = await prepared(t);
  const before = sends(env).length;
  const result = await rescueSupportPanel(env.client, options(env));
  assert.equal(result.status, 'complete', JSON.stringify(result));
  assert.equal(result.posted, false);
  assert.equal(result.messageId, (await readState(env)).messageId);
  assert.equal(sends(env).length, before);
});

test('explicit rescue reconciles a lost successful send response without a duplicate', async t => {
  const env = await prepared(t);
  const state = await readState(env);
  env.guild.source.messages.cache.delete(state.messageId);
  env.guild.losePanelResponseOnce = true;
  const initial = await rescueSupportPanel(env.client, options(env));
  assert.equal(initial.status, 'pending');
  assert.equal(initial.posted, false);
  const count = sends(env).length;
  const recovered = await rescueSupportPanel(env.client, options(env));
  assert.equal(recovered.status, 'complete', JSON.stringify(recovered));
  assert.equal(sends(env).length, count);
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
      async deferReply(payload) { this.calls.push({ method: 'defer', payload }); this.deferred = repliedFlag; throw new Error('Lost existing-ticket response'); } });
    await handle(env, existing); assert.deepEqual(existing.calls.map(call => call.method), ['defer']);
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

test('support follow-up questions and member answers remain private, update waiting state and survive restart', async t => {
  const env = await prepared(t); let record = await ticket(env); const initialDetails = record.details;
  await handle(env, privateInteraction(env, record, 'claim', administrator));
  env.guild.ioGuard = () => { throw new Error('Opening a support modal must not use Discord REST.'); };
  const question = await followupModal(env, record, 'info', administrator); delete env.guild.ioGuard;
  const submitted = noteSubmission(env, record, question, 'Which device were you using?', administrator);
  env.guild.ioGuard = () => assert.equal(submitted.deferred, true);
  await handle(env, submitted); delete env.guild.ioGuard;
  record = await readRecord(env, record.nonce); assert.equal(record.workflow.stage, 'waiting_on_member');
  assert.equal(record.workflow.history.filter(event => event.kind === 'request_info').length, 1);
  record = await addDetails(env, record, 'Windows PC, just after the menu opened.');
  assert.equal(record.workflow.stage, 'waiting_on_team'); assert.equal(record.assigneeId, SECOND_ADMIN_ID);
  assert.equal(record.details, initialDetails); assert.equal(record.workflow.history.at(-1).actorId, USER_ID);
  const before = clone(record.workflow.history); env.client = makeClient([env.guild]);
  assert.equal((await run(env)).status, 'complete'); assert.deepEqual((await readRecord(env, record.nonce)).workflow.history, before);
  const publicWrites = env.guild.mutations.filter(item => item.channelId === SOURCE_ID && item.payload);
  assert.equal(publicWrites.some(item => messageText(item.payload).includes('Which device')), false);
  assert.equal(publicWrites.some(item => messageText(item.payload).includes('Windows PC')), false);
  assert.equal(sends(env).filter(item => item.channelId === record.channelId).length, 1);
});

test('support history rechecks privacy after the last summary read for both opener and administrator', async t => {
  for (const asStaff of [false, true]) {
    const env = await prepared(t); const record = await ticket(env);
    const channel = env.guild.channels.cache.get(record.channelId);
    const fetch = channel.messages.fetch.bind(channel.messages); let reads = 0;
    channel.messages.fetch = async query => {
      const message = await fetch(query);
      if (query?.message === record.messageId && ++reads === (asStaff ? 2 : 1)) {
        channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
      }
      return message;
    };
    const event = privateInteraction(env, record, 'history', asStaff ? administrator : {});
    await handle(env, event);
    assert.equal(allText(event).includes(record.details), false,
      'No private form/history may be released after its final source read exposed the channel.');
    assert.equal((await readState(env)).historyViews?.[asStaff ? SECOND_ADMIN_ID : USER_ID], undefined);
  }
});

test('a saved support note is not rendered after a summary read exposes its channel and resumes without duplication', async t => {
  const env = await prepared(t); const record = await ticket(env);
  const modal = await followupModal(env, record, 'details'); const note = 'Private support follow-up awaiting a safe surface.';
  const channel = env.guild.channels.cache.get(record.channelId); const fetch = channel.messages.fetch.bind(channel.messages);
  channel.messages.fetch = async query => {
    const message = await fetch(query);
    if ((await readRecord(env, record.nonce)).workflow.history.some(entry => entry.text === note)) {
      channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
    }
    return message;
  };
  const before = env.guild.mutations.length;
  await handle(env, noteSubmission(env, record, modal, note));
  assert.equal(env.guild.mutations.slice(before).some(item => item.method === 'message.edit'), false);
  assert.equal((await readRecord(env, record.nonce)).workflow.history.filter(entry => entry.text === note).length, 1);
  channel.messages.fetch = fetch; channel.permissionOverwrites.cache.get(GUILD_ID).deny.add(P.ViewChannel);
  env.client = makeClient([env.guild]); assert.equal((await run(env)).status, 'complete');
  assert.match(messageText(channel.messages.cache.get(record.messageId)), /Private support follow/);
  assert.equal((await readRecord(env, record.nonce)).workflow.history.filter(entry => entry.text === note).length, 1);
});

test('support checks its private destination after the first summary intent is durable and resumes once after repair', async t => {
  const env = await prepared(t); const id = await openForm(env);
  const filename = path.join(env.dataDir, 'support-desk', 'tickets', id + '.json');
  const originalRename = fs.rename; let exposed = false; let channel;
  t.mock.method(fs, 'rename', async (from, to) => {
    const result = await originalRename(from, to);
    if (!exposed && to === filename) {
      const saved = await readRecord(env, id);
      if (saved.messageAttempted && !saved.messageId) {
        channel = env.guild.channels.cache.get(saved.channelId);
        channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel); exposed = true;
      }
    }
    return result;
  });
  await handle(env, submit(env, id));
  assert.equal(exposed, true); assert.equal(channel.messages.cache.size, 0);
  assert.equal((await readRecord(env, id)).messageAttempted, false);
  assert.equal((await readState(env)).active[USER_ID], id);
  channel.permissionOverwrites.cache.get(GUILD_ID).deny.add(P.ViewChannel);
  env.client = makeClient([env.guild]); assert.equal((await run(env)).status, 'complete');
  assert.equal(channel.messages.cache.size, 1); assert.equal(creates(env).length, 1);
});

test('support follow-up forms bind actor, source, nonce, expiry and note limits and cannot be replayed', async t => {
  const env = await prepared(t); const record = await ticket(env); const modal = await followupModal(env, record, 'details');
  const before = env.guild.mutations.length;
  for (const changes of [{ user: { id: OTHER_USER_ID } }, { guildId: OTHER_GUILD_ID }, { channelId: SOURCE_ID },
    { message: env.guild.source.messages.cache.first() }, { customId: IDS.note + 'f'.repeat(24) }]) {
    await handle(env, noteSubmission(env, record, modal, 'Not accepted from a wrong binding.', changes));
  }
  for (const text of [' ', '\u202E', 'x'.repeat(1001)]) await handle(env, noteSubmission(env, record, modal, text));
  assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 0); assert.equal(env.guild.mutations.length, before);
  const accepted = noteSubmission(env, record, modal, 'A valid private update.'); await handle(env, accepted);
  assert.match(allText(accepted), /details are saved/);
  await handle(env, noteSubmission(env, record, modal, 'A valid private update.'));
  assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 1);
  const expired = await followupModal(env, record, 'details'); env.time += 16 * 60_000;
  const late = noteSubmission(env, record, expired, 'This update is too late.'); await handle(env, late);
  assert.match(allText(late), /expired/); assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 1);
});

test('saved support notes recover a failed form-consumption write and a lost summary response without duplicate history', async t => {
  const env = await prepared(t); const record = await ticket(env); const modal = await followupModal(env, record, 'details');
  const noteId = modal.custom_id.slice(IDS.note.length); const originalRename = fs.rename; let failed = false;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (!failed && to === path.join(env.dataDir, 'support-desk.json') &&
        (await readRecord(env, record.nonce)).workflow.history.some(event => event.id === 'f:' + noteId)) {
      failed = true; throw Object.assign(new Error('Simulated index write failure'), { code: 'EIO' });
    }
    return originalRename(from, to);
  });
  await handle(env, noteSubmission(env, record, modal, 'Persisted before the nonce is consumed.'));
  assert.equal(failed, true); assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 1);
  assert.equal((await readState(env)).actionForms[USER_ID].nonce, noteId);
  await handle(env, noteSubmission(env, record, modal, 'Persisted before the nonce is consumed.'));
  assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 1);
  assert.equal((await readState(env)).actionForms[USER_ID], undefined);
  const second = await followupModal(env, record, 'details'); env.guild.loseMessageEditResponseOnce = true;
  await handle(env, noteSubmission(env, record, second, 'Saved despite an uncertain summary edit.'));
  let saved = await readRecord(env, record.nonce); assert.equal(saved.workflow.history.length, 2);
  assert.notEqual(saved.renderedRevision, saved.revision);
  env.client = makeClient([env.guild]); assert.equal((await run(env)).status, 'complete');
  saved = await readRecord(env, record.nonce); assert.equal(saved.renderedRevision, saved.revision); assert.equal(saved.workflow.history.length, 2);
  assert.equal(sends(env).filter(item => item.channelId === record.channelId).length, 1);
});

test('support history is a private stable snapshot edited in place with a full original request and recorded notes', async t => {
  const env = await prepared(t); let record = await ticket(env);
  record = await addDetails(env, record, 'First saved note.'); record = await addDetails(env, record, 'Second saved note.');
  const before = env.guild.mutations.length;
  const saved = await openHistory(env, record); assert.match(allText(saved.click), /Original request/);
  assert.ok(allText(saved.click).includes(record.details.slice(0, -1))); assert.equal(saved.view.entryCount, 2);
  const next = historyNavigation(env, saved, 'next'); await handle(env, next);
  assert.deepEqual(next.calls.map(call => call.method), ['deferUpdate', 'edit']);
  assert.match(allText(next), /First saved note/); assert.equal(next.responseMessage.id, saved.message.id);
  await handle(env, historyNavigation(env, saved, 'next', { id: next.id }));
  assert.equal((await readState(env)).historyViews[USER_ID].page, 1, 'Replaying navigation must not advance twice.');
  assert.equal(env.guild.mutations.length, before, 'Private history never posts or edits a channel message.');
  record = await addDetails(env, record, 'New activity after the snapshot.');
  const last = historyNavigation(env, saved, 'last'); await handle(env, last);
  assert.match(allText(last), /Second saved note/); assert.doesNotMatch(allText(last), /New activity/);
  const refreshed = await openHistory(env, record); assert.equal(refreshed.view.entryCount, 3);
  const newest = historyNavigation(env, refreshed, 'last'); await handle(env, newest);
  assert.match(allText(newest), /New activity after the snapshot/);
  const replaced = historyNavigation(env, saved, 'first'); await handle(env, replaced);
  assert.match(allText(replaced), /expired or could not be verified/);
});

test('history navigation reserves its order before independent update acknowledgements finish', async t => {
  const env = await prepared(t); let record = await ticket(env);
  record = await addDetails(env, record, 'First update.'); record = await addDetails(env, record, 'Second update.');
  const saved = await openHistory(env, record); const unblock = latch(); let firstStarted = false;
  const first = historyNavigation(env, saved, 'next', { async deferUpdate() {
    firstStarted = true; await unblock.promise; this.deferred = true; this.calls.push({ method: 'deferUpdate', payload: {} });
  } });
  const firstPending = handle(env, first); assert.equal(firstStarted, true);
  const second = historyNavigation(env, saved, 'next'); const secondPending = handle(env, second);
  try {
    assert.equal(second.deferred, true);
    assert.equal((await readState(env)).historyViews[USER_ID].page, 0);
  } finally { unblock.release(); await Promise.all([firstPending, secondPending]); }
  assert.equal((await readState(env)).historyViews[USER_ID].page, 2);
  assert.match(allText(second), /Second update/);
});

test('a follow-up modal opens immediately while a prior ticket update waits on Discord', async t => {
  const env = await prepared(t); const record = await ticket(env); const entered = latch(); const unblock = latch();
  env.guild.beforeMessageEdit = async () => { entered.release(); await unblock.promise; };
  const claiming = handle(env, privateInteraction(env, record, 'claim', administrator)); await entered.promise;
  let timer;
  try {
    const opening = followupModal(env, record, 'details');
    const modal = await Promise.race([opening, new Promise(resolve => { timer = setTimeout(() => resolve(null), 1000); })]);
    assert.ok(modal?.custom_id.startsWith(IDS.note), 'Local form preparation must not wait behind network-bound ticket work.');
  } finally { clearTimeout(timer); unblock.release(); await claiming; delete env.guild.beforeMessageEdit; }
});

test('queued support staff actions recheck revoked administrator authority and distinguish uncertain reads', async t => {
  const env = await prepared(t); const record = await ticket(env); const entered = latch(); const unblock = latch();
  env.guild.beforeMessageEdit = async () => { entered.release(); await unblock.promise; };
  const first = handle(env, privateInteraction(env, record, 'claim', administrator)); await entered.promise;
  const closing = privateInteraction(env, record, 'close', secondAdmin); const second = handle(env, closing);
  assert.equal(closing.deferred, true); env.guild.staff.delete(OTHER_USER_ID);
  unblock.release(); await Promise.all([first, second]); delete env.guild.beforeMessageEdit;
  assert.equal((await readRecord(env, record.nonce)).status, 'open'); assert.match(allText(closing), /Current server administrator access/);
  for (const [failure, expected] of [
    [Object.assign(new Error('Uncertain authority read with private marker'), { code: 'ECONNRESET' }), /could not be verified/],
    [Object.assign(new Error('Unknown member'), { code: 10007, status: 404 }), /Current server administrator access/],
  ]) {
    env.guild.memberFetchError = failure;
    const click = privateInteraction(env, record, 'close', secondAdmin); const before = env.guild.mutations.length;
    await handle(env, click); assert.match(allText(click), expected); assert.doesNotMatch(allText(click), /private marker/);
    assert.equal((await readRecord(env, record.nonce)).status, 'open'); assert.equal(env.guild.mutations.length, before);
  }
});

test('an administrator lookup cannot leave support mutations using an outdated private overwrite snapshot', async t => {
  const env = await prepared(t); const record = await ticket(env); const channel = env.guild.channels.cache.get(record.channelId);
  env.guild.beforeMemberFetch = async () => { channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel); };
  const claim = privateInteraction(env, record, 'claim', secondAdmin); const before = env.guild.mutations.length;
  await handle(env, claim);
  assert.equal((await readRecord(env, record.nonce)).assigneeId, null); assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 0);
  assert.match(allText(claim), /SUPPORT_CHANNEL_CONFLICT/); assert.equal(env.guild.mutations.length, before);
});

test('support actions and history reject known administrator revocation during the final private summary read', async t => {
  for (const action of ['claim', 'close', 'reopen', 'info', 'details', 'history', 'next']) {
    const env = await prepared(t); let record = await ticket(env);
    record = await addDetails(env, record, 'PRIVATE_SUPPORT_EVIDENCE');
    if (action === 'reopen') record = await close(env, record);
    const opened = action === 'next' ? await openHistory(env, record, secondAdmin) : null;
    const modal = ['info', 'details'].includes(action) ? await followupModal(env, record, action, secondAdmin) : null;
    const before = await readRecord(env, record.nonce); const beforeState = await readState(env);
    const fetchMember = env.guild.members.fetch; let freshMember;
    env.guild.members.fetch = async (...args) => { freshMember = await fetchMember(...args); return freshMember; };
    const channel = env.guild.channels.cache.get(record.channelId); const fetch = channel.messages.fetch; let reads = 0;
    channel.messages.fetch = async (...args) => {
      const result = await fetch(...args);
      if (++reads === 2) { env.guild.staff.delete(OTHER_USER_ID); freshMember.permissions.remove(P.Administrator); }
      return result;
    };
    const event = modal ? noteSubmission(env, record, modal, 'This revoked staff update must not be accepted.', secondAdmin)
      : opened ? historyNavigation(env, opened, 'next') : privateInteraction(env, record, action, secondAdmin);
    await handle(env, event);
    assert.ok(reads >= 2, action); assert.deepEqual(await readRecord(env, record.nonce), before, action);
    assert.deepEqual((await readState(env)).historyViews, beforeState.historyViews, action);
    assert.deepEqual((await readState(env)).pendingReopens, beforeState.pendingReopens, action);
    assert.doesNotMatch(allText(event), /PRIVATE_SUPPORT_EVIDENCE/, action);
    assert.match(allText(event), /administrator access/, action);
  }
});

test('support history preserves privacy when known authority or source changes while its view is being saved', async t => {
  for (const change of ['authority', 'privacy', 'replacement', 'category-removed']) {
    const env = await prepared(t); let record = await ticket(env); record = await addDetails(env, record, 'PRIVATE_SUPPORT_EVIDENCE');
    const channel = env.guild.channels.cache.get(record.channelId); const state = await readState(env);
    const fetchMember = env.guild.members.fetch; let freshMember;
    env.guild.members.fetch = async (...args) => { freshMember = await fetchMember(...args); return freshMember; };
    const rename = fs.rename; let changed = false;
    const stub = t.mock.method(fs, 'rename', async (from, to) => {
      await rename(from, to);
      if (!changed && to === path.join(env.dataDir, 'support-desk.json') && (await readState(env)).historyViews?.[OTHER_USER_ID]) {
        changed = true;
        if (change === 'authority') { env.guild.staff.delete(OTHER_USER_ID); freshMember.permissions.remove(P.Administrator); }
        else if (change === 'privacy') channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
        else if (change === 'replacement') env.guild.channels.cache.set(record.channelId, { ...channel, topic: 'Changed by an administrator.' });
        else env.guild.channels.cache.delete(state.categoryId);
      }
    });
    const event = privateInteraction(env, record, 'history', secondAdmin); await handle(env, event); stub.mock.restore();
    assert.equal(changed, true, change); assert.doesNotMatch(allText(event), /PRIVATE_SUPPORT_EVIDENCE|Please help me/, change);
    const view = (await readState(env)).historyViews[OTHER_USER_ID];
    assert.equal(view.messageId, null, change); assert.equal(view.renderedPage, null, change);
  }
});

test('support history remains a read-only operation with bot read access and no administrator service for the opener', async t => {
  const env = await prepared(t); let record = await ticket(env); record = await addDetails(env, record, 'Read-only support detail.');
  const original = await readRecord(env, record.nonce); const before = env.guild.mutations.length;
  env.guild.members.me.permissions = new PermissionsBitField([P.ViewChannel, P.ReadMessageHistory]);
  env.guild.fetch = async () => { throw new Error('The opener should not depend on administrator role lookups.'); };
  const opened = await openHistory(env, record); const next = historyNavigation(env, opened, 'next'); await handle(env, next);
  assert.match(allText(next), /support detail/);
  assert.deepEqual(await readRecord(env, record.nonce), original); assert.equal(env.guild.mutations.length, before);
});

test('support history rejects a category removed after its parallel category read while the ticket lookup returns', async t => {
  const env = await prepared(t); const record = await ticket(env); const state = await readState(env);
  const fetch = env.guild.channels.fetch; let removed = false;
  env.guild.channels.fetch = async (...args) => {
    const value = await fetch(...args);
    if (args[0] === record.channelId) { env.guild.channels.cache.delete(state.categoryId); removed = true; }
    return value;
  };
  const event = privateInteraction(env, record, 'history'); await handle(env, event);
  assert.equal(removed, true); assert.equal((await readState(env)).historyViews?.[USER_ID], undefined);
  assert.doesNotMatch(allText(event), /Please help me/);
});

test('private history rejects a different viewer, guild, channel, response, application or expired view', async t => {
  const env = await prepared(t); let record = await ticket(env); record = await addDetails(env, record, 'PRIVATEEVIDENCETOKEN');
  const saved = await openHistory(env, record);
  for (const changes of [{ user: { id: OTHER_USER_ID } }, { guildId: OTHER_GUILD_ID }, { channelId: SOURCE_ID },
    { message: { ...copyReply(saved.message), id: '800000000000009999' } },
    { message: { ...copyReply(saved.message), applicationId: OTHER_USER_ID } },
    { message: { ...copyReply(saved.message), webhookId: OTHER_USER_ID } }]) {
    const click = historyNavigation(env, { ...saved, message: copyReply(saved.message) }, 'last', changes);
    await handle(env, click); assert.doesNotMatch(allText(click), /PRIVATEEVIDENCETOKEN/);
    assert.equal((await readState(env)).historyViews[USER_ID].page, 0);
  }
  env.time += 16 * 60_000;
  const expired = historyNavigation(env, { ...saved, message: copyReply(saved.message) }, 'last'); await handle(env, expired);
  assert.match(allText(expired), /expired or could not be verified/); assert.doesNotMatch(allText(expired), /PRIVATEEVIDENCETOKEN/);
});

test('every administrator history page checks current authority while the opener keeps access during role-read outages', async t => {
  for (const uncertain of [false, true]) {
    const env = await prepared(t); let record = await ticket(env); record = await addDetails(env, record, 'PRIVATEEVIDENCETOKEN');
    const saved = await openHistory(env, record, secondAdmin);
    if (uncertain) env.guild.memberFetchError = Object.assign(new Error('Authority response unavailable'), { code: 'ECONNRESET' });
    else env.guild.staff.delete(OTHER_USER_ID);
    const denied = historyNavigation(env, saved, 'last'); await handle(env, denied);
    assert.doesNotMatch(allText(denied), /PRIVATEEVIDENCETOKEN/);
    assert.match(allText(denied), uncertain ? /could not be verified/ : /Current server administrator access/);
    assert.equal((await readState(env)).historyViews[OTHER_USER_ID].page, 0);
    env.guild.fetch = async () => { throw new Error('Opener access must not depend on administrator REST lookup'); };
    const own = await openHistory(env, record); const next = historyNavigation(env, own, 'last'); await handle(env, next);
    assert.match(allText(next), /PRIVATEEVIDENCETOKEN/);
  }
});

test('private history never discloses a note after channel privacy or its exact summary binding changes', async t => {
  for (const alteration of ['privacy', 'summary', 'channel']) {
    const env = await prepared(t); let record = await ticket(env); record = await addDetails(env, record, 'PRIVATEEVIDENCETOKEN');
    const saved = await openHistory(env, record); const channel = env.guild.channels.cache.get(record.channelId);
    if (alteration === 'privacy') channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
    else if (alteration === 'summary') channel.messages.cache.delete(record.messageId);
    else env.guild.channels.cache.delete(record.channelId);
    const before = env.guild.mutations.length; const click = historyNavigation(env, saved, 'last'); await handle(env, click);
    assert.doesNotMatch(allText(click), /PRIVATEEVIDENCETOKEN/); assert.equal(env.guild.mutations.length, before);
    assert.equal((await readState(env)).historyViews[USER_ID].page, 0);
    assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 1);
  }
});

test('new support modal, note and history ACK uncertainty never performs a second response or an unacknowledged action', async t => {
  for (const flag of [false, true]) {
    const env = await prepared(t); const record = await ticket(env); const before = env.guild.mutations.length;
    const opening = privateInteraction(env, record, 'details', { async showModal(modal) {
      this.calls.push({ method: 'modal', payload: modal.toJSON() }); this.replied = flag; throw new Error('Lost follow-up modal response');
    } });
    await handle(env, opening); assert.deepEqual(opening.calls.map(call => call.method), ['modal']);
    const modal = opening.calls[0].payload; let attempts = 0;
    const loseDefer = { async deferReply() { attempts++; this.deferred = flag; throw new Error('Lost initial ACK'); } };
    const note = noteSubmission(env, record, modal, 'Not accepted without its ACK.', loseDefer); await handle(env, note);
    assert.equal(note.calls.length, 0); assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 0);
    const view = privateInteraction(env, record, 'history', loseDefer); await handle(env, view);
    assert.equal(view.calls.length, 0); assert.equal((await readState(env)).historyViews, undefined); assert.equal(attempts, 2);
    assert.equal(env.guild.mutations.length, before);
    const saved = await openHistory(env, record);
    const navigation = historyNavigation(env, saved, 'next', { async deferUpdate() { attempts++; this.deferred = flag; throw new Error('Lost update ACK'); } });
    await handle(env, navigation); assert.equal(navigation.calls.length, 0); assert.equal(attempts, 3);
    assert.equal((await readState(env)).historyViews[USER_ID].page, 0);
  }
});

test('an uncertain first history response never guesses its ephemeral message ID and a fresh view recovers', async t => {
  const env = await prepared(t); let record = await ticket(env); record = await addDetails(env, record, 'PRIVATEEVIDENCETOKEN');
  env.loseReplyEditResponseOnce = true;
  const click = privateInteraction(env, record, 'history'); await handle(env, click);
  assert.equal(click.calls.filter(call => call.method === 'edit').length, 1, 'An unknown delivered history edit must not cause another blind edit.');
  const view = (await readState(env)).historyViews[USER_ID]; assert.equal(view.messageId, null);
  const delivered = { ...click.responseMessage, components: clone(click.calls.find(call => call.method === 'edit').payload.components) };
  const navigation = historyNavigation(env, { view, message: delivered }, 'last'); await handle(env, navigation);
  assert.match(allText(navigation), /expired or could not be verified/); assert.doesNotMatch(allText(navigation), /PRIVATEEVIDENCETOKEN/);
  const fresh = await openHistory(env, record); assert.notEqual(fresh.view.nonce, view.nonce);
  assert.ok(fresh.view.messageId); assert.equal(sends(env).filter(item => item.channelId === record.channelId).length, 1);
});

test('support history repairs a saved page after an uncertain edit without skipping a note or replacing its reply', async t => {
  const env = await prepared(t); let record = await ticket(env);
  record = await addDetails(env, record, 'First recorded support detail.');
  record = await addDetails(env, record, 'Second recorded support detail.');
  const opened = await openHistory(env, record); env.loseReplyEditResponseOnce = true;
  const next = historyNavigation(env, opened, 'next'); await handle(env, next);
  let view = (await readState(env)).historyViews[USER_ID];
  assert.equal(next.calls.filter(call => call.method === 'edit').length, 1);
  assert.equal(view.page, 1); assert.equal(view.renderedPage, 0); assert.equal(view.messageId, opened.message.id);
  env.client = makeClient([env.guild]);
  const repair = historyNavigation(env, opened, 'next'); await handle(env, repair);
  view = (await readState(env)).historyViews[USER_ID];
  assert.equal(view.page, 1); assert.equal(view.renderedPage, 1); assert.equal(repair.responseMessage.id, opened.message.id);
  assert.match(allText(repair), /First recorded support detail/); assert.doesNotMatch(allText(repair), /Second recorded support detail/);
  const advance = historyNavigation(env, opened, 'next'); await handle(env, advance);
  assert.equal((await readState(env)).historyViews[USER_ID].page, 2); assert.match(allText(advance), /Second recorded support detail/);
});

test('legacy support history views repair their current page once before navigating and keep their original response', async t => {
  const env = await prepared(t); let record = await ticket(env);
  record = await addDetails(env, record, 'First legacy support note.'); record = await addDetails(env, record, 'Second legacy support note.');
  const opened = await openHistory(env, record); const first = historyNavigation(env, opened, 'next'); await handle(env, first);
  const state = await readState(env); delete state.historyViews[USER_ID].renderedPage; await saveState(env, state);
  const repair = historyNavigation(env, opened, 'next'); await handle(env, repair);
  let view = (await readState(env)).historyViews[USER_ID]; assert.equal(view.page, 1); assert.equal(view.renderedPage, 1);
  assert.equal(repair.responseMessage.id, opened.message.id); assert.match(allText(repair), /First legacy support note/);
  const next = historyNavigation(env, opened, 'next'); await handle(env, next);
  view = (await readState(env)).historyViews[USER_ID]; assert.equal(view.page, 2); assert.equal(view.renderedPage, 2);
});

test('inconsistent support ownership never returns another member’s private channel through My Ticket or the area menu', async t => {
  const env = await prepared(t); const record = await ticket(env); const state = await readState(env);
  delete state.active[USER_ID]; state.active[OTHER_USER_ID] = record.nonce; state.latest[OTHER_USER_ID] = record.nonce;
  state.ticketCount = 2; await saveState(env, state); const before = env.guild.mutations.length;
  for (const click of [interaction(env, IDS.mine, { user: { id: OTHER_USER_ID } }), interaction(env, IDS.select, {
    user: { id: OTHER_USER_ID }, values: ['general'], isButton: () => false, isStringSelectMenu: () => true,
  })]) {
    await handle(env, click); assert.equal(allText(click).includes('<#' + record.channelId + '>'), false);
    assert.equal(click.calls.some(call => call.method === 'modal'), false);
  }
  assert.equal(env.guild.mutations.length, before); assert.deepEqual((await readState(env)).active, state.active);
});

test('a team question submission checks fresh authority again after its modal was opened', async t => {
  const env = await prepared(t); const record = await ticket(env); const modal = await followupModal(env, record, 'info', secondAdmin);
  const submitted = noteSubmission(env, record, modal, 'This question must not be accepted after revocation.', secondAdmin);
  env.guild.staff.delete(OTHER_USER_ID); const before = env.guild.mutations.length;
  await handle(env, submitted); assert.match(allText(submitted), /Current server administrator access/);
  assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 0); assert.equal(env.guild.mutations.length, before);
  assert.equal((await readState(env)).actionForms[OTHER_USER_ID].nonce, modal.custom_id.slice(IDS.note.length));
});

test('private support follow-up and history keep working after the public source channel is removed', async t => {
  const env = await prepared(t); let record = await ticket(env); env.guild.channels.cache.delete(SOURCE_ID);
  const before = creates(env).length;
  record = await addDetails(env, record, 'Still available in this exact private ticket.');
  const saved = await openHistory(env, record); const next = historyNavigation(env, saved, 'last'); await handle(env, next);
  assert.match(allText(next), /Still available in this exact private ticket/);
  assert.equal((await run(env)).code, 'SAVED_CHANNEL_UNAVAILABLE'); assert.equal(creates(env).length, before);
  assert.equal(env.guild.channels.cache.has(SOURCE_ID), false);
});

test('legacy closed support cards migrate in bounded batches without replacing channels, messages or original fields', async t => {
  const env = await prepared(t); const records = [];
  for (let index = 0; index < 4; index++) {
    const userId = (BigInt(USER_ID) + BigInt(index)).toString(); let record = await ticket(env, 'general', userId);
    await handle(env, privateInteraction(env, record, 'close', { user: { id: userId } }));
    record = await readRecord(env, record.nonce); assert.equal(record.status, 'closed'); delete record.workflow;
    const channel = env.guild.channels.cache.get(record.channelId); legacySummary(channel.messages.cache.get(record.messageId), record.nonce);
    await saveRecord(env, record); records.push(record);
  }
  const edits = env.guild.mutations.filter(item => item.method === 'message.edit').length;
  const sendsBefore = sends(env).length; const createsBefore = creates(env).length;
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.mutations.filter(item => item.method === 'message.edit').length - edits, 3);
  assert.equal((await run(env)).status, 'complete');
  for (const prior of records) {
    const saved = await readRecord(env, prior.nonce);
    assert.equal(saved.workflow.uiVersion, SUPPORT_TICKET_UI_VERSION); assert.equal(saved.workflow.legacy, true);
    assert.deepEqual(saved.workflow.history, []); assert.equal(saved.details, prior.details); assert.equal(saved.subject, prior.subject);
    assert.equal(saved.channelId, prior.channelId); assert.equal(saved.messageId, prior.messageId); assert.equal(saved.status, 'closed');
    assert.equal(env.guild.channels.cache.get(saved.channelId).permissionsFor(saved.userId).has(P.SendMessages), false);
  }
  assert.equal(sends(env).length, sendsBefore); assert.equal(creates(env).length, createsBefore);
});

test('legacy migration never recreates a deleted private summary', async t => {
  const env = await prepared(t); let record = await close(env, await ticket(env)); delete record.workflow; await saveRecord(env, record);
  const channel = env.guild.channels.cache.get(record.channelId); channel.messages.cache.delete(record.messageId);
  const before = env.guild.mutations.length;
  assert.equal((await run(env)).code, 'MESSAGE_UNAVAILABLE'); assert.equal(env.guild.mutations.length, before);
  record = await readRecord(env, record.nonce); assert.equal(record.status, 'closed'); assert.equal(record.workflow, undefined);
});

test('an uncertain legacy summary is reconciled across old and new exact controls and ambiguity is never adopted', async t => {
  for (const ambiguous of [false, true]) {
    const env = await prepared(t); const id = await openForm(env); env.guild.loseSummaryResponseOnce = true;
    await handle(env, submit(env, id)); const record = await readRecord(env, id); assert.equal(record.messageId, null);
    delete record.workflow; await saveRecord(env, record);
    const channel = env.guild.channels.cache.get(record.channelId); const original = channel.messages.cache.first();
    legacySummary(original, id);
    if (ambiguous) channel.addMessage(buildSupportTicket({ ...record, status: 'open' }));
    const before = sends(env).length; const result = await run(env); const saved = await readRecord(env, id);
    if (ambiguous) { assert.equal(result.code, 'AMBIGUOUS_EXISTING_MESSAGE'); assert.equal(saved.messageId, null); }
    else {
      assert.equal(result.status, 'complete'); assert.equal(saved.status, 'open'); assert.equal(saved.messageId, original.id);
      assert.equal(saved.workflow.uiVersion, SUPPORT_TICKET_UI_VERSION); assert.deepEqual(saved.workflow.history, []);
    }
    assert.equal(sends(env).length, before); assert.equal(creates(env).length, 1);
  }
});

test('a support history beyond the old record limit can still close at capacity and cannot reopen into an unclosable state', async t => {
  const env = await prepared(t); let record = await ticket(env);
  for (let number = 1; number < SUPPORT_HISTORY_LIMIT; number++) appendSupportEvent(record, {
    id: 'f:' + number.toString(16).padStart(24, '0'), kind: 'add_details', actorId: USER_ID, at: env.time, text: '界'.repeat(1000),
  });
  await saveRecord(env, record);
  const bytes = (await fs.stat(path.join(env.dataDir, 'support-desk', 'tickets', record.nonce + '.json'))).size;
  assert.ok(bytes > 32768 && bytes < SUPPORT_RECORD_MAX_BYTES);
  assert.equal((await run(env)).status, 'complete');
  const details = privateInteraction(env, record, 'details'); await handle(env, details); assert.match(allText(details), /recorded activity is full/);
  record = await close(env, record); assert.equal(record.workflow.history.length, SUPPORT_HISTORY_LIMIT);
  const reopen = privateInteraction(env, record, 'reopen'); const before = env.guild.mutations.length; await handle(env, reopen);
  assert.match(allText(reopen), /recorded activity is full/); assert.equal(env.guild.mutations.length, before);
  assert.equal((await readState(env)).active[USER_ID], undefined);
  const history = await openHistory(env, record); const last = historyNavigation(env, history, 'last'); await handle(env, last);
  assert.match(allText(last), /Ticket closed/); assert.equal(history.view.entryCount, SUPPORT_HISTORY_LIMIT);
  const nextTicket = await ticket(env); assert.notEqual(nextTicket.nonce, record.nonce);
  assert.equal((await readRecord(env, record.nonce)).workflow.history.length, SUPPORT_HISTORY_LIMIT);
});

test('a saved support reopen intent restores its newer watermark before an older queued close is evaluated', async t => {
  const env = await prepared(t); let record = await close(env, await ticket(env));
  const staleClose = privateInteraction(env, record, 'close'); const newerReopen = privateInteraction(env, record, 'reopen');
  const state = await readState(env); state.active[USER_ID] = record.nonce;
  state.pendingReopens[USER_ID] = { nonce: record.nonce, actorId: USER_ID, interactionId: newerReopen.id, at: env.time };
  await saveState(env, state); await handle(env, staleClose);
  record = await readRecord(env, record.nonce);
  assert.equal(record.status, 'open'); assert.equal(record.lastActionId, newerReopen.id);
  assert.equal(record.workflow.history.filter(event => event.kind === 'closed').length, 1);
  assert.equal(record.workflow.history.filter(event => event.kind === 'reopened').length, 1);
  assert.equal((await readState(env)).pendingReopens[USER_ID], undefined);
  assert.equal((await readState(env)).active[USER_ID], record.nonce);
});

test('ill-formed note submissions never consume a form or change the ticket; valid emoji remain usable', async t => {
  const env = await prepared(t); let record = await ticket(env);
  const modal = await followupModal(env, record, 'details');
  const before = await readRecord(env, record.nonce); const state = await readState(env);
  const mutations = env.guild.mutations.length;
  for (const text of ['\uD800', '\uDC00', 'A\uD800B']) {
    const invalid = noteSubmission(env, record, modal, text); await handle(env, invalid);
    assert.match(allText(invalid), /form is expired, used or no longer matches/);
    assert.deepEqual(await readRecord(env, record.nonce), before);
    assert.deepEqual(await readState(env), state);
    assert.equal(env.guild.mutations.length, mutations);
  }
  const valid = '🐾'.repeat(500); const submitted = noteSubmission(env, record, modal, valid); await handle(env, submitted);
  record = await readRecord(env, record.nonce);
  assert.equal(record.workflow.history[0].text, valid);
  assert.equal(record.workflow.history.length, 1);
  record = await close(env, record);
  assert.equal(record.workflow.history.at(-1).kind, 'closed');
});

test('unexpected record overhead blocks a new close before saving intent or changing Discord permissions', async t => {
  const env = await prepared(t); const record = await ticket(env);
  record.extra = '';
  record.extra = 'x'.repeat(SUPPORT_RECORD_MAX_BYTES - 80 - Buffer.byteLength(JSON.stringify(record, null, 2) + '\n'));
  await saveRecord(env, record);
  const recordFile = path.join(env.dataDir, 'support-desk', 'tickets', record.nonce + '.json');
  const before = await fs.readFile(recordFile, 'utf8'); const state = await readState(env);
  const channel = env.guild.channels.cache.get(record.channelId); const mutations = env.guild.mutations.length;
  const click = privateInteraction(env, record, 'close'); await handle(env, click);
  assert.match(allText(click), /cannot safely save its final update/);
  assert.equal(await fs.readFile(recordFile, 'utf8'), before, 'Do not persist a half-started close or remove unexpected fields.');
  assert.deepEqual(await readState(env), state);
  assert.equal(channel.permissionOverwrites.cache.get(USER_ID).allow.has(P.SendMessages), true);
  assert.equal(env.guild.mutations.length, mutations);
});

test('a stored close retains its authorized intent when final-record budget blocks pending recovery', async t => {
  const env = await prepared(t); const record = await ticket(env);
  record.status = 'closing'; record.lastActorId = SECOND_ADMIN_ID; record.lastActionId = '700000000000000999'; record.revision++;
  record.extra = '';
  record.extra = 'x'.repeat(SUPPORT_RECORD_MAX_BYTES - 80 - Buffer.byteLength(JSON.stringify(record, null, 2) + '\n'));
  await saveRecord(env, record);
  const before = await readRecord(env, record.nonce); const mutations = env.guild.mutations.length;
  assert.equal((await run(env)).code, 'SUPPORT_RECORD_CAPACITY');
  assert.deepEqual(await readRecord(env, record.nonce), before);
  assert.equal((await readState(env)).active[USER_ID], record.nonce);
  assert.equal(env.guild.mutations.length, mutations, 'No permission or summary write may precede the recovery preflight.');
  assert.equal(env.guild.channels.cache.get(record.channelId).permissionOverwrites.cache.get(USER_ID).allow.has(P.SendMessages), true);
});

test('My Ticket verifies its exact saved private destination and reports deleted, changed or unavailable surfaces without links', async t => {
  for (const change of ['channel', 'category', 'summary', 'privacy', 'topic', 'message-owner', 'message-id', 'network']) {
    const env = await prepared(t); const record = await ticket(env);
    const state = await readState(env); const channel = env.guild.channels.cache.get(record.channelId);
    const originalRecord = await fs.readFile(path.join(env.dataDir, 'support-desk', 'tickets', record.nonce + '.json'), 'utf8');
    const originalIndex = await fs.readFile(path.join(env.dataDir, 'support-desk.json'), 'utf8');
    if (change === 'channel') env.guild.channels.cache.delete(channel.id);
    if (change === 'category') env.guild.channels.cache.delete(state.categoryId);
    if (change === 'summary') channel.messages.cache.clear();
    if (change === 'privacy') channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
    if (change === 'topic') channel.topic = 'A different private conversation';
    if (change === 'message-owner') channel.messages.cache.get(record.messageId).author.id = OTHER_USER_ID;
    if (change === 'message-id') {
      const message = channel.messages.cache.get(record.messageId);
      channel.messages.fetch = async () => ({ ...message, id: '400000000000000999' });
    }
    if (change === 'network') env.guild.channelFetchError = new Error('Private transport details must stay private');
    const before = env.guild.mutations.length;
    const click = interaction(env, IDS.mine); env.guild.ioGuard = () => assert.equal(click.deferred, true);
    await handle(env, click);
    const text = allText(click);
    assert.doesNotMatch(text, new RegExp(record.channelId), change);
    assert.doesNotMatch(text, /Waiting for team|Private transport|Please help me understand/, change);
    assert.match(text, /no longer available|changed and could not be verified|could not be checked/, change);
    assert.equal(env.guild.mutations.length, before, change);
    assert.equal(await fs.readFile(path.join(env.dataDir, 'support-desk', 'tickets', record.nonce + '.json'), 'utf8'), originalRecord);
    assert.equal(await fs.readFile(path.join(env.dataDir, 'support-desk.json'), 'utf8'), originalIndex);
  }
});

test('My Ticket rechecks privacy after its summary read and remains a read-only operation without role-management rights', async t => {
  const env = await prepared(t); const record = await ticket(env); const channel = env.guild.channels.cache.get(record.channelId);
  env.guild.members.me.permissions.remove(P.ManageRoles);
  let writes = 0;
  t.mock.method(fs, 'writeFile', async () => { writes++; throw new Error('Discovery may not write state.'); });
  const click = interaction(env, IDS.mine); await handle(env, click);
  assert.match(allText(click), new RegExp(record.channelId)); assert.equal(writes, 0);
  const fetch = channel.messages.fetch;
  channel.messages.fetch = async query => {
    const message = await fetch(query);
    channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
    return message;
  };
  const changed = interaction(env, IDS.mine); await handle(env, changed);
  assert.doesNotMatch(allText(changed), new RegExp(record.channelId));
  assert.match(allText(changed), /changed and could not be verified/);
  assert.equal(writes, 0);
});

test('the support area menu defers its existing-ticket lookup and never offers a deleted destination', async t => {
  const env = await prepared(t); const record = await ticket(env);
  env.guild.channels.cache.delete(record.channelId);
  const click = interaction(env, IDS.select, { values: ['appeal'], isButton: () => false, isStringSelectMenu: () => true });
  env.guild.ioGuard = () => assert.equal(click.deferred, true);
  const before = env.guild.mutations.length;
  await handle(env, click);
  assert.deepEqual(click.calls.map(call => call.method), ['defer', 'edit']);
  assert.match(allText(click), /no longer available/);
  assert.doesNotMatch(allText(click), new RegExp(record.channelId));
  assert.equal(env.guild.mutations.length, before);
  assert.equal((await readState(env)).active[USER_ID], record.nonce);
});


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
const { provisionApplications, handleApplicationInteraction } = require('../bot/applications.cjs');
const { repostSupportPortal } = require('../bot/repost-support-portal.cjs');
const { buildApplicationPanel, buildApplicationModal, buildApplicationSummary, APPLICATION_LIMITS: LIMITS, APPLICATION_FIELDS: FIELDS,
  APPLICATION_IDS: IDS, privateIds } = require('../bot/application-content.cjs');
const { APPLICATION_TICKET_UI_VERSION, APPLICATION_HISTORY_LIMIT, APPLICATION_RECORD_MAX_BYTES,
  appendApplicationEvent } = require('../bot/application-workflow.cjs');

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
      delete() { throw new Error('Applications must be archived, never deleted.'); },
    };
    channel.permissionOverwrites.set = async raw => channel.edit({ permissionOverwrites: raw });
    channel.permissionOverwrites.edit = async (target, changes, editOptions) => {
      assert.equal(editOptions?.type, OverwriteType.Member, 'Archiving an application must identify its uncached opener as a member overwrite.');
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
        delete() { throw new Error('Application messages must not be deleted.'); },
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

function makeGuild() {
  const guild = makeBaseGuild();
  guild.ownerId = SECOND_ADMIN_ID;
  guild.administrators = new Set([SECOND_ADMIN_ID]);
  guild.authorityReads = [];
  guild.fetch = async () => {
    guild.ioGuard?.(); guild.authorityReads.push('guild');
    if (guild.authorityError) throw guild.authorityError;
    return { id: guild.id, ownerId: guild.currentOwnerId ?? guild.ownerId };
  };
  const roles = guild.roles.cache;
  Object.assign(guild.roles.everyone, { name: '@everyone', managed: false, position: 0, guild });
  let nextRole = 500000000000000000n;
  guild.addRole = (name, permissions = 0n, extra = {}) => {
    const role = { id: (++nextRole).toString(), name, permissions: new PermissionsBitField(permissions), managed: false,
      mentionable: false, hoist: false, position: 1, guild, ...extra };
    roles.set(role.id, role);
    return role;
  };
  guild.roles.fetch = async () => { guild.ioGuard?.(); return new Collection(roles); };
  guild.roles.create = async options => {
    guild.ioGuard?.();
    guild.mutations.push({ method: 'role.create', options });
    assert.equal(options.permissions, 0n);
    assert.equal(options.mentionable, false);
    assert.equal(options.hoist, false);
    assert.equal(options.position, undefined);
    if (guild.roleCreateUncertainOnce) {
      guild.roleCreateUncertainOnce = false;
      throw Object.assign(new Error('Uncertain role create'), { code: 'ECONNRESET' });
    }
    const role = guild.addRole(options.name);
    if (guild.loseRoleCreateOnce) {
      guild.loseRoleCreateOnce = false;
      throw Object.assign(new Error('Lost role create response'), { code: 'ECONNRESET' });
    }
    return role;
  };
  guild.members.me.roles = { highest: { comparePositionTo: role => (guild.botPosition ?? 100) - role.position } };
  const members = new Collection();
  guild.members.fetchMe = async () => { guild.ioGuard?.(); return guild.members.me; };
  guild.members.fetch = async options => {
    guild.ioGuard?.();
    assert.equal(options.force, true, 'Role grants must be confirmed by an uncached member fetch.');
    assert.equal(options.cache, false);
    const id = options.user;
    if (guild.unknownMembers?.has(id)) throw Object.assign(new Error('Unknown Member'), { code: 10007, status: 404 });
    if (!members.has(id)) {
      const membership = new Collection();
      const member = { id, guild, user: { id, bot: false }, roles: { cache: membership, add: async roleId => {
        guild.ioGuard?.();
        await guild.beforeRoleAdd?.();
        assert.equal(typeof roleId, 'string', 'Only a single-role PUT is permitted.');
        guild.mutations.push({ method: 'role.add', userId: id, roleId });
        if (guild.rejectRoleGrantOnce) {
          const error = guild.rejectRoleGrantOnce;
          guild.rejectRoleGrantOnce = null;
          throw error;
        }
        membership.set(roleId, roles.get(roleId));
        if (guild.loseRoleGrantOnce) {
          guild.loseRoleGrantOnce = false;
          throw Object.assign(new Error('Lost role grant response'), { code: 'ECONNRESET' });
        }
        return member;
      } } };
      members.set(id, member);
    }
    members.get(id).permissions = new PermissionsBitField(guild.administrators.has(id) ? P.Administrator : 0n);
    return members.get(id);
  };
  guild.memberRecords = members;
  return guild;
}
async function environment(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pet-crackers-applications-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const guild = makeGuild();
  const env = { dataDir, guild, client: makeClient([guild]), time: Date.now(), nextInteraction: 700000000000000000n,
    nextReply: 800000000000000000n };
  await fs.writeFile(path.join(dataDir, 'server-layout.json'), JSON.stringify({ schema: 1, guildId: GUILD_ID,
    categoryIds: {}, channelIds: { support: SOURCE_ID }, completedVersion: null }));
  return env;
}
const options = env => ({ dataDir: env.dataDir, now: () => env.time });
const run = env => provisionApplications(env.client, options(env));
const handle = (env, interaction) => handleApplicationInteraction(interaction, options(env));
const readState = env => fs.readFile(path.join(env.dataDir, 'applications.json'), 'utf8').then(JSON.parse);
const readRecord = (env, nonce) => fs.readFile(path.join(env.dataDir, 'applications', 'records', nonce + '.json'), 'utf8').then(JSON.parse);
const creates = env => env.guild.mutations.filter(item => item.method === 'channel.create' && item.options.type === ChannelType.GuildText);
const roleCreates = env => env.guild.mutations.filter(item => item.method === 'role.create');
const roleGrants = env => env.guild.mutations.filter(item => item.method === 'role.add');
function interaction(env, customId, changes = {}) {
  const calls = [];
  return { id: (++env.nextInteraction).toString(), client: env.client, guildId: GUILD_ID, guild: env.guild, channelId: SOURCE_ID, channel: env.guild.source,
    user: { id: USER_ID }, memberPermissions: new PermissionsBitField(), message: env.guild.source.messages.cache.first(),
    customId, deferred: false, replied: false, calls, isButton: () => true, isModalSubmit: () => false,
    async showModal(modal) { assert.equal(this.deferred || this.replied, false); calls.push({ method: 'modal', payload: modal.toJSON() }); this.replied = true; },
    async deferReply(payload) { assert.ok(Number(payload.flags) & MessageFlags.Ephemeral); this.deferred = true; calls.push({ method: 'defer', payload }); },
    async deferUpdate() { this.deferred = true; calls.push({ method: 'deferUpdate', payload: {} }); },
    async editReply(payload) {
      assert.equal(this.deferred, true); assert.equal(Number(payload.flags) & MessageFlags.Ephemeral, 0); validateV2(payload);
      calls.push({ method: 'edit', payload }); await env.beforeReplyEdit?.(this, payload);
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
  const env = await environment(t);
  assert.equal((await run(env)).status, 'complete');
  return env;
}
async function openForm(env, kind = 'tester', userId = USER_ID) {
  const opening = interaction(env, 'pc:apply:' + kind, { user: { id: userId } });
  await handle(env, opening);
  const modal = opening.calls.find(call => call.method === 'modal');
  assert.ok(modal, JSON.stringify(opening.calls));
  return modal.payload.custom_id.slice('pc:apply:submit:'.length);
}
function submit(env, nonce, kind = 'tester', changes = {}) {
  const values = { username: 'PetTester', devices: 'Windows PC', availability: '3 hours a week, CET',
    motivation: 'I enjoy finding clear reproduction steps.', profiles: 'https://example.com/my-channel',
    samples: 'https://example.com/my-video', plan: 'I would make beginner guides.', ...changes.values };
  const components = FIELDS[kind].map(key => ({ type: ComponentType.Label, component: { type: ComponentType.TextInput, customId: key, value: values[key] } }));
  return interaction(env, 'pc:apply:submit:' + nonce, { isButton: () => false, isModalSubmit: () => true,
    fields: new ModalSubmitFields(components), ...changes });
}
async function application(env, kind = 'tester', userId = USER_ID) {
  const id = await openForm(env, kind, userId);
  await handle(env, submit(env, id, kind, { user: { id: userId } }));
  const record = await readRecord(env, id);
  assert.equal(record.status, 'pending');
  return record;
}
const administrator = { user: { id: SECOND_ADMIN_ID }, memberPermissions: new PermissionsBitField([P.Administrator]) };
function privateInteraction(env, record, route, changes = {}) {
  const channel = env.guild.channels.cache.get(record.channelId);
  return interaction(env, 'pc:apply:' + route + ':' + record.nonce, { channelId: channel.id, channel,
    message: channel.messages.cache.get(record.messageId), ...changes });
}
function allText(interaction) { return interaction.calls.map(call => messageText(call.payload)).join('\n'); }
async function decisionEvent(env, record, action, changes = {}) {
  if (action === 'approve') return privateInteraction(env, record, action, { ...administrator, ...changes });
  const opened = privateInteraction(env, record, 'decline', { ...administrator, ...changes });
  await handle(env, opened);
  const modal = opened.calls.find(call => call.method === 'modal').payload;
  return privateInteraction(env, record, 'unused', { ...administrator, ...changes, customId: modal.custom_id,
    isButton: () => false, isModalSubmit: () => true,
    fields: new ModalSubmitFields([{ type: ComponentType.Label, component: { type: ComponentType.TextInput,
      customId: 'reason', value: 'A new team decision requires current reviewer authority.' } }]) });
}
function latch() { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; }
async function followupModal(env, record, action = 'details', changes = {}) {
  const opened = privateInteraction(env, record, action, changes); await handle(env, opened);
  const modal = opened.calls.find(call => call.method === 'modal'); assert.ok(modal, allText(opened)); return modal.payload;
}
function followupSubmission(env, record, modal, text, changes = {}) {
  return privateInteraction(env, record, 'details', { customId: modal.custom_id, isButton: () => false, isModalSubmit: () => true,
    fields: new ModalSubmitFields([{ type: ComponentType.Label, component: { type: ComponentType.TextInput, customId: 'note', value: text } }]), ...changes });
}
async function addDetails(env, record, text, changes = {}) {
  const modal = await followupModal(env, record, 'details', changes);
  const event = followupSubmission(env, record, modal, text, changes); await handle(env, event);
  assert.match(allText(event), /details are saved/); return readRecord(env, record.nonce);
}
async function openApplicationHistory(env, record, changes = {}) {
  const event = privateInteraction(env, record, 'history', changes); await handle(env, event);
  const view = (await readState(env)).historyViews?.[event.user.id];
  assert.ok(view?.messageId, allText(event)); assert.equal(event.responseMessage?.id, view.messageId);
  return { view, message: event.responseMessage, event };
}
function historyNavigation(env, saved, action, changes = {}) {
  return interaction(env, IDS[action] + saved.view.nonce, { user: { id: saved.view.userId }, channelId: saved.view.channelId,
    channel: env.guild.channels.cache.get(saved.view.channelId), message: saved.message, ...changes });
}
function legacySummary(message, id) {
  const expected = new Set(privateIds(id, { legacy: true }));
  const controls = message.components.flatMap(component => component.components || []).filter(component => expected.has(component.custom_id));
  assert.equal(controls.length, 2);
  message.components = [{ type: ComponentType.TextDisplay, content: 'Legacy private application.' },
    { type: ComponentType.ActionRow, components: clone(controls) }];
}

test('application questions, applicant updates and assignment stay private and survive restart without changing the original form', async t => {
  const env = await prepared(t); let record = await application(env); const original = clone(record.fields);
  await handle(env, privateInteraction(env, record, 'claim', administrator));
  env.guild.ioGuard = () => { throw new Error('Opening an application follow-up must not use Discord REST.'); };
  const modal = await followupModal(env, record, 'info', administrator); delete env.guild.ioGuard;
  const question = followupSubmission(env, record, modal, 'Which mobile device could you test on?', administrator);
  env.guild.ioGuard = () => assert.equal(question.deferred, true);
  await handle(env, question); delete env.guild.ioGuard;
  record = await readRecord(env, record.nonce);
  assert.equal(record.workflow.stage, 'waiting_on_applicant'); assert.equal(record.workflow.assigneeId, SECOND_ADMIN_ID);
  record = await addDetails(env, record, 'A team note leaves the question open.', administrator);
  assert.equal(record.workflow.stage, 'waiting_on_applicant');
  record = await addDetails(env, record, 'I can test on Android.');
  assert.equal(record.workflow.stage, 'waiting_on_team'); assert.deepEqual(record.fields, original);
  const saved = clone(record); env.client = makeClient([env.guild]); assert.equal((await run(env)).status, 'complete');
  assert.deepEqual(await readRecord(env, record.nonce), saved);
  assert.equal(env.guild.mutations.filter(item => item.channelId === SOURCE_ID && item.payload)
    .some(item => /Which mobile|test on Android/.test(messageText(item.payload))), false);
  assert.equal(creates(env).length, 1);
});

test('application follow-up forms bind actor, source, nonce, expiry and valid bounded text', async t => {
  const env = await prepared(t); const record = await application(env); const modal = await followupModal(env, record);
  const before = env.guild.mutations.length;
  for (const changes of [{ user: { id: OTHER_USER_ID } }, { guildId: OTHER_GUILD_ID }, { channelId: SOURCE_ID },
    { message: env.guild.source.messages.cache.first() }, { customId: IDS.submit + 'f'.repeat(24) }]) {
    await handle(env, followupSubmission(env, record, modal, 'Rejected wrong binding.', changes));
  }
  for (const value of [' ', '\u202e', '\ud800', 'x'.repeat(1001)]) await handle(env, followupSubmission(env, record, modal, value));
  assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 0); assert.equal(env.guild.mutations.length, before);
  await handle(env, followupSubmission(env, record, modal, 'Valid details 🐾.'));
  await handle(env, followupSubmission(env, record, modal, 'Valid details 🐾.'));
  assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 1);
  const expired = await followupModal(env, record); env.time += 16 * 60_000;
  const late = followupSubmission(env, record, expired, 'Too late.'); await handle(env, late);
  assert.match(allText(late), /expired/); assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 1);
  const forbidden = privateInteraction(env, record, 'info'); await handle(env, forbidden);
  assert.equal(forbidden.calls.some(call => call.method === 'modal'), false);
});

test('application notes recover failed form consumption and lost summary responses without duplicate activity', async t => {
  const env = await prepared(t); const record = await application(env); const modal = await followupModal(env, record);
  const id = modal.custom_id.slice(IDS.submit.length); const originalRename = fs.rename; let failed = false;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (!failed && to === path.join(env.dataDir, 'applications.json') &&
        (await readRecord(env, record.nonce)).workflow.history.some(entry => entry.id === 'f:' + id)) {
      failed = true; throw Object.assign(new Error('State consumption failed'), { code: 'EIO' });
    }
    return originalRename(from, to);
  });
  await handle(env, followupSubmission(env, record, modal, 'Saved before the index write.'));
  assert.equal(failed, true); assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 1);
  assert.equal((await readState(env)).forms[USER_ID].nonce, id);
  await handle(env, followupSubmission(env, record, modal, 'Saved before the index write.'));
  assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 1); assert.equal((await readState(env)).forms[USER_ID], undefined);
  const second = await followupModal(env, record); env.guild.loseMessageEditResponseOnce = true;
  await handle(env, followupSubmission(env, record, second, 'Saved despite an uncertain edit.'));
  let saved = await readRecord(env, record.nonce); assert.equal(saved.workflow.history.length, 2);
  assert.notEqual(saved.workflow.revision, saved.workflow.renderedRevision);
  env.client = makeClient([env.guild]); assert.equal((await run(env)).status, 'complete');
  saved = await readRecord(env, record.nonce); assert.equal(saved.workflow.revision, saved.workflow.renderedRevision);
  assert.equal(saved.workflow.history.length, 2); assert.equal(creates(env).length, 1);
});

test('accepted application notes stay durable when the final rendering read exposes the destination and recover after repair', async t => {
  const env = await prepared(t); const record = await application(env); const modal = await followupModal(env, record);
  const channel = env.guild.channels.cache.get(record.channelId); const message = channel.messages.cache.get(record.messageId);
  message.attachments.set('600000000000000999', { id: '600000000000000999', name: 'retained-example.png', size: 12 });
  const fetch = channel.messages.fetch; let exposed = false;
  channel.messages.fetch = async (...args) => {
    const result = await fetch(...args);
    if (!exposed && (await readRecord(env, record.nonce)).workflow.history.length) {
      exposed = true; channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
    }
    return result;
  };
  const before = env.guild.mutations.length;
  await handle(env, followupSubmission(env, record, modal, 'Saved details must remain private.'));
  assert.equal(exposed, true); assert.equal(env.guild.mutations.length, before);
  let saved = await readRecord(env, record.nonce);
  assert.equal(saved.workflow.history.length, 1); assert.equal(saved.workflow.history[0].text, 'Saved details must remain private.');
  assert.notEqual(saved.workflow.revision, saved.workflow.renderedRevision);
  assert.equal((await readState(env)).forms[USER_ID], undefined);
  assert.equal((await run(env)).code, 'PRIVATE_CHANNEL_CONFLICT'); assert.equal(env.guild.mutations.length, before);
  channel.permissionOverwrites.cache.get(GUILD_ID).deny.add(P.ViewChannel);
  env.client = makeClient([env.guild]); assert.equal((await run(env)).status, 'complete');
  saved = await readRecord(env, record.nonce);
  assert.equal(saved.workflow.history.length, 1); assert.equal(saved.workflow.revision, saved.workflow.renderedRevision);
  assert.equal(message.attachments.size, 1); assert.match(messageText(message), /Saved details must remain private/);
  assert.equal(creates(env).length, 1);
});

test('application assignment belongs to one current administrator and old actions cannot undo a later release', async t => {
  const env = await prepared(t); const record = await application(env);
  const outsider = privateInteraction(env, record, 'claim'); await handle(env, outsider);
  assert.equal((await readRecord(env, record.nonce)).workflow.assigneeId, null);
  env.guild.administrators.add(OTHER_USER_ID);
  const otherAdmin = { user: { id: OTHER_USER_ID }, memberPermissions: new PermissionsBitField(P.Administrator) };
  const first = privateInteraction(env, record, 'claim', administrator);
  const competing = privateInteraction(env, record, 'claim', otherAdmin);
  await Promise.all([handle(env, first), handle(env, competing)]);
  assert.equal((await readRecord(env, record.nonce)).workflow.assigneeId, SECOND_ADMIN_ID);
  assert.match(allText(competing), /Another administrator/);
  const foreignRelease = privateInteraction(env, record, 'release', otherAdmin); await handle(env, foreignRelease);
  assert.match(allText(foreignRelease), /Only that reviewer/);
  await handle(env, privateInteraction(env, record, 'release', administrator));
  const released = await readRecord(env, record.nonce); assert.equal(released.workflow.assigneeId, null);
  assert.deepEqual(released.workflow.history.map(entry => entry.kind), ['claimed', 'released']);
  env.client = makeClient([env.guild]);
  const replay = privateInteraction(env, record, 'claim', { ...administrator, id: first.id }); await handle(env, replay);
  assert.deepEqual((await readRecord(env, record.nonce)).workflow, released.workflow);
});

test('application assignment rechecks the saved active reservation after fresh authority and source reads', async t => {
  const env = await prepared(t); const record = await application(env); const before = env.guild.mutations.length;
  const fetch = env.guild.fetch; let changed = false;
  env.guild.fetch = async (...args) => {
    if (!changed) {
      changed = true; const state = await readState(env); delete state.active[USER_ID + ':tester'];
      await fs.writeFile(path.join(env.dataDir, 'applications.json'), JSON.stringify(state));
    }
    return fetch(...args);
  };
  const event = privateInteraction(env, record, 'claim', administrator); await handle(env, event);
  assert.equal(changed, true); assert.equal(env.guild.mutations.length, before);
  assert.deepEqual((await readRecord(env, record.nonce)).workflow, record.workflow);
  assert.match(allText(event), /STATE_INVALID/);
});

test('an earlier slow application claim ACK cannot overtake the later release, while other forms still open', async t => {
  const env = await prepared(t); const record = await application(env); const ack = latch();
  const first = privateInteraction(env, record, 'claim', administrator);
  first.deferReply = async function (payload) { await ack.promise; this.deferred = true; this.calls.push({ method: 'defer', payload }); };
  const firstTask = handle(env, first);
  const next = privateInteraction(env, record, 'release', administrator); const nextTask = handle(env, next);
  const unrelated = await openForm(env, 'creator', OTHER_USER_ID); assert.ok(unrelated);
  ack.release(); await Promise.all([firstTask, nextTask]);
  const saved = await readRecord(env, record.nonce);
  assert.equal(saved.workflow.assigneeId, null); assert.deepEqual(saved.workflow.history.map(entry => entry.kind), ['claimed', 'released']);
  assert.equal(saved.workflow.lastActionId, next.id);
});

test('application history is a private stable snapshot edited in place with full form, notes and the actual final decision', async t => {
  const env = await prepared(t); let record = await application(env, 'creator');
  record = await addDetails(env, record, 'First recorded example.');
  record = await addDetails(env, record, 'Second recorded example.');
  const original = clone(record); const opened = await openApplicationHistory(env, record);
  assert.equal(opened.view.entryCount, 2); assert.equal(opened.view.includeDecision, false);
  assert.equal(opened.message.webhookId, BOT_ID); assert.equal(opened.message.applicationId, BOT_ID);
  assert.match(allText(opened.event), /Content plan/);
  const last = historyNavigation(env, opened, 'last'); await handle(env, last);
  assert.match(allText(last), /Second recorded example/); assert.equal(last.responseMessage.id, opened.message.id);
  record = await addDetails(env, record, 'A newer example outside the snapshot.');
  const stable = historyNavigation(env, opened, 'last'); await handle(env, stable);
  assert.match(allText(stable), /Second recorded example/); assert.doesNotMatch(allText(stable), /newer example/);
  const prev = historyNavigation(env, opened, 'previous'); await handle(env, prev); assert.match(allText(prev), /First recorded example/);
  const first = historyNavigation(env, opened, 'first'); await handle(env, first); assert.match(allText(first), /Original|Content plan/);
  const stateText = JSON.stringify(await readState(env)); assert.equal(stateText.includes('First recorded example.'), false);
  assert.equal(stateText.includes(record.fields.plan), false);
  assert.deepEqual(record.fields, original.fields);
  await handle(env, await decisionEvent(env, record, 'decline'));
  record = await readRecord(env, record.nonce); const finalView = await openApplicationHistory(env, record);
  assert.equal(finalView.view.includeDecision, true);
  const decision = historyNavigation(env, finalView, 'last'); await handle(env, decision);
  assert.match(allText(decision), /Declined/); assert.match(allText(decision), /Reviewed by/);
  assert.match(allText(decision), /current reviewer authority/);
});

test('application follow-ups recheck current authority, final form consent and active bindings after remote reads', async t => {
  for (const failure of ['revoked', 'expired', 'replaced', 'active-slot', 'latest-pointer', 'privacy']) {
    const env = await prepared(t); const record = await application(env);
    const modal = await followupModal(env, record, 'info', administrator);
    const originalFetch = env.guild.fetch; let changed = false;
    env.guild.fetch = async (...args) => {
      if (!changed) {
        changed = true;
        if (failure === 'revoked') { env.guild.currentOwnerId = OTHER_USER_ID; env.guild.administrators.delete(SECOND_ADMIN_ID); }
        if (failure === 'expired') env.time += 16 * 60_000;
        if (failure === 'replaced') await followupModal(env, record, 'info', administrator);
        if (failure === 'active-slot' || failure === 'latest-pointer') {
          const current = await readState(env);
          if (failure === 'active-slot') delete current.active[USER_ID + ':tester'];
          else current.latest[USER_ID + ':tester'] = 'f'.repeat(24);
          await fs.writeFile(path.join(env.dataDir, 'applications.json'), JSON.stringify(current));
        }
        if (failure === 'privacy') env.guild.channels.cache.get(record.channelId).permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
      }
      return originalFetch(...args);
    };
    await handle(env, followupSubmission(env, record, modal, 'This question must not be committed.', administrator));
    assert.equal(changed, true, failure);
    assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 0, failure);
    assert.ok((await readState(env)).forms[SECOND_ADMIN_ID], failure);
  }
});

test('new application actions and history reject administrator revocation during their private source reads', async t => {
  for (const action of ['claim', 'info', 'details', 'history', 'next']) for (const revokeOn of [1, 2]) {
    const env = await prepared(t); let record = await application(env);
    record = await addDetails(env, record, 'Only the applicant or current team may read this note.');
    const opened = action === 'next' ? await openApplicationHistory(env, record, administrator) : null;
    const modal = ['info', 'details'].includes(action) ? await followupModal(env, record, action, administrator) : null;
    const before = clone(await readRecord(env, record.nonce)); const stateBefore = await readState(env);
    const channel = env.guild.channels.cache.get(record.channelId); const fetch = channel.messages.fetch; let reads = 0;
    channel.messages.fetch = async (...args) => {
      const result = await fetch(...args);
      if (++reads === revokeOn) {
        env.guild.currentOwnerId = OTHER_USER_ID; env.guild.ownerId = OTHER_USER_ID;
        env.guild.administrators.delete(SECOND_ADMIN_ID);
        env.guild.memberRecords.get(SECOND_ADMIN_ID)?.permissions.remove(P.Administrator);
      }
      return result;
    };
    const event = modal ? followupSubmission(env, record, modal, 'This staff note must not be saved.', administrator)
      : opened ? historyNavigation(env, opened, 'next', administrator) : privateInteraction(env, record, action, administrator);
    await handle(env, event);
    assert.ok(reads >= revokeOn, action + ': the delayed revocation boundary must be exercised');
    assert.deepEqual(await readRecord(env, record.nonce), before, action);
    assert.deepEqual((await readState(env)).historyViews, stateBefore.historyViews, action);
    assert.doesNotMatch(allText(event), /current team may read this note|Content plan|Roblox username/, action);
    assert.match(allText(event), /administrator access/, action);
  }
});

test('application history stops known authority or private-source changes during its durable view write before releasing content', async t => {
  for (const change of ['authority', 'privacy', 'replacement', 'category-removed']) {
    const env = await prepared(t); let record = await application(env);
    record = await addDetails(env, record, 'An applicant-only detail that must stay private.');
    const channel = env.guild.channels.cache.get(record.channelId); const state = await readState(env);
    const rename = fs.rename; let changed = false;
    const stub = t.mock.method(fs, 'rename', async (from, to) => {
      await rename(from, to);
      if (!changed && to === path.join(env.dataDir, 'applications.json') && (await readState(env)).historyViews?.[SECOND_ADMIN_ID]) {
        changed = true;
        if (change === 'authority') {
          env.guild.ownerId = OTHER_USER_ID; env.guild.currentOwnerId = OTHER_USER_ID;
          env.guild.administrators.delete(SECOND_ADMIN_ID);
          env.guild.memberRecords.get(SECOND_ADMIN_ID)?.permissions.remove(P.Administrator);
        } else if (change === 'privacy') channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
        else if (change === 'replacement') {
          const replacement = { ...channel, topic: 'A manual replacement must not receive the original application content.' };
          env.guild.channels.cache.set(record.channelId, replacement);
        } else env.guild.channels.cache.delete(state.categoryId);
      }
    });
    const event = privateInteraction(env, record, 'history', administrator); await handle(env, event); stub.mock.restore();
    assert.equal(changed, true, change);
    const view = (await readState(env)).historyViews[SECOND_ADMIN_ID];
    assert.equal(view.messageId, null, change); assert.equal(view.renderedPage, null, change);
    assert.doesNotMatch(allText(event), /Roblox username|applicant-only detail/, change);
  }
});

test('application history rejects a category removed from the SDK cache while its final channel snapshot returns', async t => {
  const env = await prepared(t); const record = await application(env); const state = await readState(env);
  const fetch = env.guild.channels.fetch; let reads = 0;
  env.guild.channels.fetch = async (...args) => {
    const snapshot = await fetch(...args);
    if (args[0] === undefined && ++reads === 2) env.guild.channels.cache.delete(state.categoryId);
    return snapshot;
  };
  const event = privateInteraction(env, record, 'history'); await handle(env, event);
  assert.equal(reads, 2); assert.equal((await readState(env)).historyViews?.[USER_ID], undefined);
  assert.doesNotMatch(allText(event), /Roblox username/);
});

test('a saved application history page stays unconfirmed if authority changes before output and a fresh authorized view works', async t => {
  const env = await prepared(t); let record = await application(env);
  record = await addDetails(env, record, 'First saved note.'); record = await addDetails(env, record, 'Second saved note.');
  const opened = await openApplicationHistory(env, record, administrator); const rename = fs.rename; let revoked = false;
  const stub = t.mock.method(fs, 'rename', async (from, to) => {
    await rename(from, to);
    if (!revoked && to === path.join(env.dataDir, 'applications.json') && (await readState(env)).historyViews?.[SECOND_ADMIN_ID]?.page === 1) {
      revoked = true; env.guild.ownerId = OTHER_USER_ID; env.guild.currentOwnerId = OTHER_USER_ID;
      env.guild.administrators.delete(SECOND_ADMIN_ID); env.guild.memberRecords.get(SECOND_ADMIN_ID)?.permissions.remove(P.Administrator);
    }
  });
  const blocked = historyNavigation(env, opened, 'next', administrator); await handle(env, blocked); stub.mock.restore();
  let view = (await readState(env)).historyViews[SECOND_ADMIN_ID];
  assert.equal(revoked, true); assert.equal(view.page, 1); assert.equal(view.renderedPage, 0);
  assert.doesNotMatch(allText(blocked), /First saved note|Second saved note/);
  env.guild.administrators.add(SECOND_ADMIN_ID);
  const fresh = await openApplicationHistory(env, record, administrator);
  assert.notEqual(fresh.view.nonce, opened.view.nonce); assert.equal(fresh.view.page, 0); assert.equal(fresh.view.renderedPage, 0);
  const next = historyNavigation(env, fresh, 'next', administrator); await handle(env, next);
  view = (await readState(env)).historyViews[SECOND_ADMIN_ID];
  assert.equal(view.page, 1); assert.equal(view.renderedPage, 1); assert.match(allText(next), /First saved note/);
});

test('application history is read-only, needs only bot read access and rechecks every non-applicant viewer', async t => {
  const env = await prepared(t); let record = await application(env);
  record = await addDetails(env, record, 'A private calibration detail');
  const file = path.join(env.dataDir, 'applications', 'records', record.nonce + '.json'); const bytes = await fs.readFile(file);
  env.guild.members.me.permissions.remove(P.ManageRoles); env.guild.members.me.permissions.remove(P.ManageChannels);
  env.guild.authorityError = new Error('The applicant does not need an administrator lookup.');
  const own = await openApplicationHistory(env, record);
  const last = historyNavigation(env, own, 'last'); await handle(env, last);
  assert.match(allText(last), /private calibration detail/); assert.deepEqual(await fs.readFile(file), bytes);
  delete env.guild.authorityError;
  env.guild.administrators.add(OTHER_USER_ID);
  const otherAdmin = { user: { id: OTHER_USER_ID }, memberPermissions: new PermissionsBitField(P.Administrator) };
  const staff = await openApplicationHistory(env, record, otherAdmin); const stateBefore = await readState(env);
  env.guild.administrators.delete(OTHER_USER_ID);
  const revoked = historyNavigation(env, staff, 'last', otherAdmin); await handle(env, revoked);
  assert.match(allText(revoked), /no longer have current/); assert.doesNotMatch(allText(revoked), /calibration/);
  assert.deepEqual((await readState(env)).historyViews[OTHER_USER_ID], stateBefore.historyViews[OTHER_USER_ID]);
});

test('application history refuses changed destinations after its last summary read without saving a view', async t => {
  for (const change of ['privacy', 'deleted', 'wrong-id']) {
    const env = await prepared(t); const record = await application(env); const channel = env.guild.channels.cache.get(record.channelId);
    const fetch = channel.messages.fetch.bind(channel.messages);
    channel.messages.fetch = async query => {
      const message = await fetch(query);
      if (change === 'privacy') channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
      if (change === 'deleted') env.guild.channels.cache.delete(record.channelId);
      if (change === 'wrong-id') channel.id = '200000000000000999';
      return message;
    };
    const event = privateInteraction(env, record, 'history'); await handle(env, event);
    assert.equal((await readState(env)).historyViews?.[USER_ID], undefined, change);
    assert.equal(event.calls.some(call => call.payload.components?.some(component => component.components?.some(item => item.custom_id?.startsWith(IDS.first)))), false, change);
    assert.deepEqual(await readRecord(env, record.nonce), record);
  }
});

test('application history rejects a saved snapshot changed during the final remote source read', async t => {
  for (const change of ['entry-count', 'snapshot-time']) {
    const env = await prepared(t); let record = await application(env);
    record = await addDetails(env, record, 'Original snapshot note.');
    const opened = await openApplicationHistory(env, record);
    record = await addDetails(env, record, 'Later note outside the accepted snapshot.');
    const channel = env.guild.channels.cache.get(record.channelId); const fetch = channel.messages.fetch; let changed = false;
    channel.messages.fetch = async (...args) => {
      const result = await fetch(...args);
      if (!changed) {
        changed = true; const state = await readState(env); const view = state.historyViews[USER_ID];
        if (change === 'entry-count') view.entryCount = 2;
        else { view.createdAt += 1; view.expiresAt += 1; }
        await fs.writeFile(path.join(env.dataDir, 'applications.json'), JSON.stringify(state));
      }
      return result;
    };
    const event = historyNavigation(env, opened, 'last'); await handle(env, event);
    assert.equal(changed, true, change); assert.doesNotMatch(allText(event), /Later note|Original snapshot note/, change);
    const view = (await readState(env)).historyViews[USER_ID];
    assert.equal(view.page, 0, change); assert.equal(view.lastActionId, null, change);
  }
});

test('application history binds the viewer, original source, application, expiry and bot-owned ephemeral response', async t => {
  for (const change of ['actor', 'guild', 'channel', 'message-id', 'application', 'webhook', 'expired', 'source-message', 'entity']) {
    const env = await prepared(t); let record = await application(env);
    record = await addDetails(env, record, 'Confidential application update');
    const saved = await openApplicationHistory(env, record); const before = await readState(env);
    const changes = {};
    if (change === 'actor') changes.user = { id: OTHER_USER_ID };
    if (change === 'guild') changes.guildId = OTHER_GUILD_ID;
    if (change === 'channel') changes.channelId = SOURCE_ID;
    if (['message-id', 'application', 'webhook'].includes(change)) {
      changes.message = { ...saved.message, components: clone(saved.message.components), flags: new MessageFlagsBitField(saved.message.flags.bitfield) };
      if (change === 'message-id') changes.message.id = '800000000000000999';
      if (change === 'application') changes.message.applicationId = OTHER_USER_ID;
      if (change === 'webhook') changes.message.webhookId = OTHER_USER_ID;
    }
    if (change === 'expired') env.time += 16 * 60_000;
    if (change === 'source-message' || change === 'entity') {
      const state = await readState(env);
      if (change === 'source-message') state.historyViews[USER_ID].sourceMessageId = '400000000000000999';
      else state.historyViews[USER_ID].applicationNonce = 'f'.repeat(24);
      await fs.writeFile(path.join(env.dataDir, 'applications.json'), JSON.stringify(state));
    }
    const event = historyNavigation(env, saved, 'last', changes); await handle(env, event);
    assert.doesNotMatch(allText(event), /Confidential application update/, change);
    assert.equal((await readState(env)).historyViews[USER_ID].page, before.historyViews[USER_ID].page, change);
    assert.deepEqual(await readRecord(env, record.nonce), record);
  }
});

test('application history repairs an uncertain navigation edit in place without skipping the saved page or creating another view', async t => {
  const env = await prepared(t); let record = await application(env);
  record = await addDetails(env, record, 'First immutable note'); record = await addDetails(env, record, 'Second immutable note');
  const saved = await openApplicationHistory(env, record);
  env.loseReplyEditResponseOnce = true;
  const next = historyNavigation(env, saved, 'next'); await handle(env, next);
  let view = (await readState(env)).historyViews[USER_ID];
  assert.equal(view.page, 1); assert.equal(view.renderedPage, 0);
  assert.equal(next.calls.filter(call => call.method === 'edit').length, 1, 'An unknown view edit must not be replaced by a second blind response.');
  env.client = makeClient([env.guild]);
  const recover = historyNavigation(env, saved, 'next'); await handle(env, recover);
  view = (await readState(env)).historyViews[USER_ID]; assert.equal(view.page, 1); assert.equal(view.renderedPage, 1);
  assert.equal(view.messageId, saved.message.id); assert.match(allText(recover), /First immutable note/);
  const advance = historyNavigation(env, saved, 'next'); await handle(env, advance);
  assert.equal((await readState(env)).historyViews[USER_ID].page, 2); assert.match(allText(advance), /Second immutable note/);
});

test('uncertain first application history replies keep their unconfirmed identity and require a fresh view', async t => {
  const env = await prepared(t); const record = await application(env); env.loseReplyEditResponseOnce = true;
  const event = privateInteraction(env, record, 'history'); await handle(env, event);
  const view = (await readState(env)).historyViews[USER_ID];
  assert.equal(view.messageId, null); assert.equal(view.renderedPage, null);
  assert.equal(event.calls.filter(call => call.method === 'edit').length, 1);
  const stale = historyNavigation(env, { view, message: event.responseMessage }, 'next'); await handle(env, stale);
  assert.match(allText(stale), /Open Application History again/);
  const current = await openApplicationHistory(env, record); assert.notEqual(current.view.nonce, view.nonce);
});

test('uncertain application follow-up modals and navigation acknowledgements never trigger a second ACK or mutation', async t => {
  for (const repliedFlag of [false, true]) {
    const env = await prepared(t); const record = await application(env);
    const opened = privateInteraction(env, record, 'details');
    opened.showModal = async function (modal) { this.calls.push({ method: 'modal', payload: modal.toJSON() }); this.replied = repliedFlag; throw new Error('Lost initial modal response'); };
    await handle(env, opened); assert.equal(opened.calls.length, 1);
    const form = (await readState(env)).forms[USER_ID]; assert.ok(form);
    await handle(env, followupSubmission(env, record, opened.calls[0].payload, 'The delivered modal remains usable.'));
    assert.equal((await readRecord(env, record.nonce)).workflow.history.length, 1);
    const saved = await openApplicationHistory(env, await readRecord(env, record.nonce));
    const next = historyNavigation(env, saved, 'next');
    next.deferUpdate = async function () { this.calls.push({ method: 'deferUpdate', payload: {} }); this.deferred = repliedFlag; throw new Error('Lost initial defer update'); };
    await handle(env, next); assert.equal(next.calls.length, 1);
    assert.equal((await readState(env)).historyViews[USER_ID].page, 0);
  }
});

test('legacy pending and decided application summaries migrate in place while preserving original records and files', async t => {
  const env = await prepared(t); const pending = await application(env);
  const decided = await application(env, 'creator', OTHER_USER_ID);
  await handle(env, await decisionEvent(env, decided, 'decline'));
  const originals = [];
  for (const id of [pending.nonce, decided.nonce]) {
    const record = await readRecord(env, id); delete record.workflow; originals.push(clone(record));
    await fs.writeFile(path.join(env.dataDir, 'applications', 'records', id + '.json'), JSON.stringify(record));
    const message = env.guild.channels.cache.get(record.channelId).messages.cache.get(record.messageId);
    legacySummary(message, id);
    message.attachments.set('600000000000000010', { id: '600000000000000010', name: 'retained.png', size: 12 });
  }
  const createsBefore = creates(env).length; const grantsBefore = roleGrants(env).length;
  assert.equal((await run(env)).status, 'complete');
  for (const original of originals) {
    const record = await readRecord(env, original.nonce);
    assert.deepEqual({ ...record, workflow: undefined }, { ...original, workflow: undefined });
    assert.equal(record.workflow.legacy, true); assert.equal(record.workflow.uiVersion, APPLICATION_TICKET_UI_VERSION);
    assert.deepEqual(record.workflow.history, []);
    const message = env.guild.channels.cache.get(record.channelId).messages.cache.get(record.messageId);
    assert.equal(message.attachments.size, 1);
    assert.ok(message.components.some(component => component.components?.some(item => item.custom_id === IDS.history + record.nonce)));
  }
  assert.equal(creates(env).length, createsBefore); assert.equal(roleGrants(env).length, grantsBefore);
});

test('old closed application migration is bounded and does not recreate a removed summary or public channel', async t => {
  const env = await prepared(t); const originals = [];
  for (let i = 0; i < 6; i++) {
    const record = await application(env, 'tester', String(300000000000000020n + BigInt(i)));
    await handle(env, await decisionEvent(env, record, 'decline'));
    const saved = await readRecord(env, record.nonce); delete saved.workflow; originals.push(saved);
    await fs.writeFile(path.join(env.dataDir, 'applications', 'records', saved.nonce + '.json'), JSON.stringify(saved));
    legacySummary(env.guild.channels.cache.get(saved.channelId).messages.cache.get(saved.messageId), saved.nonce);
  }
  const edits = () => env.guild.mutations.filter(item => item.method === 'message.edit' && item.channelId !== SOURCE_ID).length;
  const before = edits(); assert.equal((await run(env)).status, 'complete'); assert.equal(edits() - before, 3);
  assert.equal((await run(env)).status, 'complete'); assert.equal(edits() - before, 6);
  assert.equal((await run(env)).status, 'complete'); assert.equal(edits() - before, 6);
  const removed = originals[0]; const latest = await readRecord(env, removed.nonce); delete latest.workflow;
  await fs.writeFile(path.join(env.dataDir, 'applications', 'records', removed.nonce + '.json'), JSON.stringify(latest));
  env.guild.channels.cache.get(removed.channelId).messages.cache.delete(removed.messageId); env.guild.channels.cache.delete(SOURCE_ID);
  const mutations = env.guild.mutations.length;
  for (let i = 0; i < 3; i++) await run(env);
  assert.equal(env.guild.mutations.length, mutations);
  assert.equal(env.guild.channels.cache.get(removed.channelId).messages.cache.has(removed.messageId), false);
  assert.equal(env.guild.channels.cache.has(SOURCE_ID), false);
  assert.deepEqual((await readRecord(env, removed.nonce)).decision, removed.decision);
});

test('unknown legacy application sends reconcile both exact control sets and refuse ambiguous copies', async t => {
  for (const ambiguous of [false, true]) {
    const env = await prepared(t); const id = await openForm(env); env.guild.loseSummaryResponseOnce = true;
    await handle(env, submit(env, id)); const record = await readRecord(env, id);
    assert.equal(record.status, 'preparing'); assert.equal(record.messageId, null); assert.equal(record.messageAttempted, true);
    const channel = env.guild.channels.cache.get(record.channelId); const first = channel.messages.cache.first(); legacySummary(first, id);
    delete record.workflow; await fs.writeFile(path.join(env.dataDir, 'applications', 'records', id + '.json'), JSON.stringify(record));
    if (ambiguous) channel.addMessage(buildApplicationSummary({ ...record, status: 'pending' }));
    const sends = env.guild.mutations.filter(item => item.method === 'send').length; const result = await run(env);
    assert.equal(env.guild.mutations.filter(item => item.method === 'send').length, sends);
    const saved = await readRecord(env, id);
    if (ambiguous) {
      assert.equal(result.code, 'AMBIGUOUS_EXISTING_MESSAGE'); assert.equal(saved.messageId, null); assert.equal(saved.status, 'preparing');
    } else {
      assert.equal(result.status, 'complete'); assert.equal(saved.messageId, first.id); assert.equal(saved.status, 'pending');
      assert.equal(saved.workflow.uiVersion, APPLICATION_TICKET_UI_VERSION);
    }
  }
});

test('an application with full saved activity remains decidable and preserves every note, file and original field', async t => {
  const env = await prepared(t); let record = await application(env); const fields = clone(record.fields);
  for (let i = 0; i < APPLICATION_HISTORY_LIMIT; i++) appendApplicationEvent(record, {
    id: 'f:' + i.toString(16).padStart(24, '0'), kind: 'add_details', actorId: USER_ID, at: env.time, text: '界'.repeat(1000),
  });
  await fs.writeFile(path.join(env.dataDir, 'applications', 'records', record.nonce + '.json'), JSON.stringify(record));
  const channel = env.guild.channels.cache.get(record.channelId); const summary = channel.messages.cache.get(record.messageId);
  summary.attachments.set('600000000000000011', { id: '600000000000000011', name: 'kept.png', size: 12 });
  assert.equal((await run(env)).status, 'complete');
  const more = privateInteraction(env, record, 'details'); await handle(env, more); assert.match(allText(more), /recorded activity is full/);
  assert.equal(more.calls.some(call => call.method === 'modal'), false);
  await handle(env, await decisionEvent(env, record, 'approve'));
  record = await readRecord(env, record.nonce); assert.equal(record.status, 'approved');
  assert.equal(record.workflow.history.length, APPLICATION_HISTORY_LIMIT); assert.deepEqual(record.fields, fields);
  assert.equal(summary.attachments.size, 1); assert.equal((await readState(env)).active[USER_ID + ':tester'], undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(record, null, 2)) < APPLICATION_RECORD_MAX_BYTES);
});

test('new application activity cannot consume the final decision reserve and corrupt decision-state combinations fail closed', async t => {
  {
    const env = await prepared(t); const record = await application(env);
    record.retainedMetadata = 'x'.repeat(APPLICATION_RECORD_MAX_BYTES - Buffer.byteLength(JSON.stringify(record, null, 2)) - 2500);
    const filename = path.join(env.dataDir, 'applications', 'records', record.nonce + '.json');
    await fs.writeFile(filename, JSON.stringify(record)); const before = await fs.readFile(filename);
    const modal = await followupModal(env, record); const event = followupSubmission(env, record, modal, 'A'.repeat(1000)); await handle(env, event);
    assert.match(allText(event), /saved data needs administrator attention/); assert.deepEqual(await fs.readFile(filename), before);
    assert.ok((await readState(env)).forms[USER_ID]);
  }
  for (const change of [record => { record.decision = { action: 'approve', actorId: SECOND_ADMIN_ID, at: record.createdAt, reason: '' }; },
    record => { record.roleGrantedAt = record.createdAt; },
    record => { record.status = 'declined'; record.decision = { action: 'decline', actorId: SECOND_ADMIN_ID, at: record.createdAt, reason: 'Reason' }; record.roleGrantedAt = record.createdAt; }]) {
    const env = await prepared(t); const record = await application(env); change(record);
    const filename = path.join(env.dataDir, 'applications', 'records', record.nonce + '.json'); const bytes = JSON.stringify(record);
    await fs.writeFile(filename, bytes); const before = env.guild.mutations.length;
    await handle(env, privateInteraction(env, record, 'approve', administrator)); await run(env);
    assert.equal(env.guild.mutations.length, before); assert.equal(await fs.readFile(filename, 'utf8'), bytes);
    assert.equal((await readState(env)).active[USER_ID + ':tester'], record.nonce);
  }
});

test('new published team panel has exactly three dropdown menus with five team positions', () => {
  const payload = buildApplicationPanel();
  validateV2(payload);
  const all = payload.components.flatMap(row => row.components || []);
  const menus = all.filter(item => item.type === ComponentType.StringSelect);
  assert.equal(menus.length, 3);
  assert.deepEqual(menus.map(item => item.placeholder), ['Support Options', 'Ingame Options', 'Join the Team']);
  assert.deepEqual(menus[2].options.map(option => option.value), [
    'team_creator', 'team_discord_mod', 'team_ingame_mod', 'team_helper', 'team_tester',
  ]);
  assert.ok(menus[2].options.every(option => !!option.emoji));
});

test('real SDK application components are flat, bounded, English and use genuine Label modals', () => {
  const panel = buildApplicationPanel();
  validateV2(panel);
  assert.equal(panel.components.some(component => component.type === ComponentType.Container), false);
  assert.match(messageText(panel), /Tester/);
  for (const kind of ['tester', 'creator', 'decline']) {
    const modal = buildApplicationModal({ nonce: 'a'.repeat(24), kind }).toJSON();
    assert.ok(modal.components.length <= 5);
    assert.ok(modal.components.every(component => component.type === ComponentType.Label && component.component.type === ComponentType.TextInput));
  }
  for (const kind of ['tester', 'creator']) {
    const fields = Object.fromEntries(FIELDS[kind].map(key => [key, '@'.repeat(LIMITS[key])]));
    const payload = buildApplicationSummary({ nonce: 'b'.repeat(24), userId: USER_ID, kind, fields,
      status: 'declined', decision: { reason: '@'.repeat(LIMITS.reason) } });
    validateV2(payload);
    assert.ok(messageText(payload).length <= 4000);
    assert.match(messageText(payload), /@\u200B/);
  }
});

test('new application decisions recheck privacy after the final administrator summary read', async t => {
  for (const action of ['approve', 'decline']) {
    const env = await prepared(t); const record = await application(env);
    const event = await decisionEvent(env, record, action);
    const channel = env.guild.channels.cache.get(record.channelId);
    const fetch = channel.messages.fetch.bind(channel.messages); let reads = 0;
    channel.messages.fetch = async query => {
      const message = await fetch(query);
      if (query?.message === record.messageId && ++reads === 2) channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
      return message;
    };
    await handle(env, event);
    const after = await readRecord(env, record.nonce);
    assert.equal(after.status, 'pending', action);
    assert.equal(after.decision, null, action);
    assert.equal(roleGrants(env).length, 0, action);
  }
});

test('the first application summary is not posted if its history read exposes the private destination', async t => {
  const env = await prepared(t); const id = await openForm(env);
  const create = env.guild.channels.create.bind(env.guild.channels); let affected;
  env.guild.channels.create = async value => {
    const channel = await create(value);
    if (value.type === ChannelType.GuildText) {
      affected = channel; const fetch = channel.messages.fetch.bind(channel.messages);
      channel.messages.fetch = async query => {
        const result = await fetch(query); channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel); return result;
      };
    }
    return channel;
  };
  await handle(env, submit(env, id));
  assert.ok(affected);
  assert.equal(affected.messages.cache.size, 0, 'No private application form may be posted to the exposed destination.');
  const saved = await readRecord(env, id);
  assert.equal(saved.status, 'preparing');
  assert.equal(saved.messageAttempted, false, 'A definitely unsent preflight must not leave an uncertain-send marker.');
  assert.equal((await readState(env)).active[USER_ID + ':tester'], id);
});

test('an accepted application approval does not grant a role when its recovery summary read exposes the channel', async t => {
  const env = await prepared(t); const record = await application(env);
  env.guild.rejectRoleGrantOnce = Object.assign(new Error('Retry the authorized role later'), { code: 'ECONNRESET' });
  await handle(env, await decisionEvent(env, record, 'approve'));
  assert.equal((await readRecord(env, record.nonce)).status, 'approving');
  const grants = roleGrants(env).length;
  const channel = env.guild.channels.cache.get(record.channelId); const fetch = channel.messages.fetch.bind(channel.messages);
  channel.messages.fetch = async query => {
    const result = await fetch(query); channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel); return result;
  };
  await run(env);
  assert.equal(roleGrants(env).length, grants);
  assert.equal((await readRecord(env, record.nonce)).status, 'approving');
  channel.messages.fetch = fetch; channel.permissionOverwrites.cache.get(GUILD_ID).deny.add(P.ViewChannel);
  env.client = makeClient([env.guild]); assert.equal((await run(env)).status, 'complete');
  assert.equal((await readRecord(env, record.nonce)).status, 'approved');
  assert.equal(roleGrants(env).length, grants + 1);
});

test('application grants check the private source from the final role guard after member and channel waits', async t => {
  for (const stage of ['target-member', 'final-channels']) {
    const env = await prepared(t); const record = await application(env);
    const channel = env.guild.channels.cache.get(record.channelId);
    const memberFetch = env.guild.members.fetch.bind(env.guild.members);
    const channelFetch = env.guild.channels.fetch.bind(env.guild.channels);
    let fetchedTarget = false; let exposed = false;
    const expose = () => { channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel); exposed = true; };
    env.guild.members.fetch = async query => {
      const member = await memberFetch(query);
      if (query.user === USER_ID) { fetchedTarget = true; if (stage === 'target-member') expose(); }
      return member;
    };
    env.guild.channels.fetch = async query => {
      const channels = await channelFetch(query);
      if (stage === 'final-channels' && fetchedTarget && !query) expose();
      return channels;
    };
    await handle(env, await decisionEvent(env, record, 'approve'));
    assert.equal(exposed, true, stage);
    assert.equal(roleGrants(env).length, 0, stage);
    const saved = await readRecord(env, record.nonce);
    assert.equal(saved.status, 'approving'); assert.equal(saved.roleGrantedAt, null);
    assert.equal((await readState(env)).active[USER_ID + ':tester'], record.nonce);
    env.guild.members.fetch = memberFetch; env.guild.channels.fetch = channelFetch;
    channel.permissionOverwrites.cache.get(GUILD_ID).deny.add(P.ViewChannel);
    env.client = makeClient([env.guild]); assert.equal((await run(env)).status, 'complete');
    assert.equal((await readRecord(env, record.nonce)).status, 'approved');
    assert.equal(roleGrants(env).length, 1);
  }
});

test('owner-requested repost creates exactly one new three-menu portal and preserves applications', async t => {
  const env = await prepared(t);
  const old = (await readState(env)).messageId;
  const before = env.guild.mutations.filter(row => row.method === 'send' && row.channelId === SOURCE_ID).length;
  const result = await repostSupportPortal(env.client, options(env));
  assert.equal(result.status, 'complete', JSON.stringify(result));
  assert.equal(result.posted, true);
  const next = await readState(env);
  assert.notEqual(next.messageId, old);
  assert.equal(env.guild.source.messages.cache.has(next.messageId), true);
  const panel = JSON.parse(await fs.readFile(path.join(env.dataDir, 'applications-panel.json'), 'utf8'));
  assert.equal(panel.messageId, next.messageId);
  const newMessage = env.guild.source.messages.cache.get(next.messageId);
  const menus = newMessage.components.flatMap(row => row.components || []).filter(item => item.type === ComponentType.StringSelect);
  assert.deepEqual(menus.map(item => item.placeholder), ['Support Options', 'Ingame Options', 'Join the Team']);
  assert.match(messageText(env.guild.source.messages.cache.get(old)), /Open the latest Pet Crackers/);
  const after = env.guild.mutations.filter(row => row.method === 'send' && row.channelId === SOURCE_ID).length;
  assert.equal(after, before + 1);
  assert.equal((await repostSupportPortal(env.client, options(env))).status, 'complete');
  assert.equal(env.guild.mutations.filter(row => row.method === 'send' && row.channelId === SOURCE_ID).length, after);
  const followup = await run(env);
  assert.equal(followup.status, 'complete', JSON.stringify(followup));
});

test('explicit repost proceeds from a verified older application panel version without duplicate posts', async t => {
  const env = await prepared(t);
  const oldIndex = await readState(env);
  const filename = path.join(env.dataDir, 'applications-panel.json');
  const older = JSON.parse(await fs.readFile(filename, 'utf8'));
  older.version = 'pet-crackers-applications-portal-2';
  await fs.writeFile(filename, JSON.stringify(older));

  const result = await repostSupportPortal(env.client, options(env));
  assert.equal(result.status, 'complete', JSON.stringify(result));
  assert.equal(result.posted, true);
  assert.notEqual((await readState(env)).messageId, oldIndex.messageId);
  assert.equal((await repostSupportPortal(env.client, options(env))).status, 'complete');
  assert.equal(env.guild.mutations.filter(row => row.method === 'send' && row.channelId === SOURCE_ID).length, 2);
});

test('lost successful portal POST is recovered by saved nonce and not duplicated', async t => {
  const env = await prepared(t);
  env.guild.losePanelResponseOnce = true;
  const first = await repostSupportPortal(env.client, options(env));
  assert.equal(first.status, 'pending');
  assert.equal(first.code, 'REPOST_RETRY_PENDING');
  const sent = env.guild.mutations.filter(row => row.method === 'send' && row.channelId === SOURCE_ID).length;
  assert.equal(sent, 2);
  assert.equal((await repostSupportPortal(env.client, options(env))).status, 'complete');
  assert.equal(env.guild.mutations.filter(row => row.method === 'send' && row.channelId === SOURCE_ID).length, sent);
  const state = await readState(env);
  assert.ok(env.guild.source.messages.cache.has(state.messageId));
});

test('upgrades the existing three-button team panel in place to visible support dropdowns', async t => {
  const env = await environment(t);
  const payload = buildApplicationPanel();
  // Recreate the exact previous panel before this revision: three app buttons,
  // with no support menus. Do not send a new message to migrate it.
  const old = env.guild.source.addMessage({ ...payload, components: payload.components.slice(0, 6) });
  const result = await run(env);
  assert.equal(result.status, 'complete', JSON.stringify(result));
  const state = await readState(env);
  assert.equal(state.messageId, old.id);
  const refreshed = env.guild.source.messages.cache.get(old.id);
  const ids = refreshed.components.flatMap(component => component.components || []).map(x => x.custom_id).filter(Boolean);
  for (const id of ['pc:apply:tester', 'pc:apply:creator', 'pc:apply:mine',
    'pc:support:area', 'pc:support:ingame', 'pc:support:ai']) assert.ok(ids.includes(id), id);
  const sent = env.guild.mutations.filter(row => row.method === 'send' && row.channelId === SOURCE_ID);
  assert.equal(sent.length, 0, 'No duplicate public team message.');
});

test('public application panel binds to saved support channel, remains idempotent and respects manual deletion', async t => {
  const env = await prepared(t);
  const state = await readState(env);
  assert.equal(state.channelId, SOURCE_ID);
  const before = env.guild.mutations.length;
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.mutations.length, before);
  env.guild.source.messages.cache.delete(state.messageId);
  assert.equal((await run(env)).code, 'MESSAGE_UNAVAILABLE');
  assert.equal(env.guild.mutations.length, before);
});

test('modal opens without network work, submission ACK precedes I/O, and replay cannot create a duplicate', async t => {
  const env = await prepared(t);
  env.guild.ioGuard = () => { throw new Error('No network is permitted before showModal'); };
  const id = await openForm(env);
  delete env.guild.ioGuard;
  const savedForm = (await readState(env)).forms[USER_ID];
  assert.equal(savedForm.nonce, id);
  assert.equal(savedForm.channelId, SOURCE_ID);
  assert.equal(savedForm.userId, USER_ID);
  const submission = submit(env, id);
  env.guild.ioGuard = () => assert.equal(submission.deferred, true);
  await handle(env, submission);
  delete env.guild.ioGuard;
  assert.equal(submission.calls[0].method, 'defer');
  assert.equal((await readRecord(env, id)).status, 'pending');
  const replay = submit(env, id);
  await handle(env, replay);
  assert.match(allText(replay), /fresh form/);
  assert.equal(creates(env).length, 1);
  assert.equal((await readState(env)).forms[USER_ID], undefined);
});

test('uncertain application and decline modal responses never issue a second initial ACK', async t => {
  for (const repliedFlag of [false, true]) {
    const env = await prepared(t); const before = env.guild.mutations.length;
    const loseModal = { async showModal(modal) {
      this.calls.push({ method: 'modal', payload: modal.toJSON() }); this.replied = repliedFlag; throw new Error('Lost modal response');
    } };
    const click = interaction(env, 'pc:apply:tester', loseModal);
    await handle(env, click); assert.deepEqual(click.calls.map(call => call.method), ['modal']);
    assert.equal(env.guild.mutations.length, before);
    const id = (await readState(env)).forms[USER_ID].nonce;
    await handle(env, submit(env, id)); const record = await readRecord(env, id);
    const beforeDecline = env.guild.mutations.length;
    const decline = privateInteraction(env, record, 'decline', { ...administrator, ...loseModal });
    await handle(env, decline); assert.deepEqual(decline.calls.map(call => call.method), ['modal']);
    assert.equal((await readRecord(env, id)).status, 'pending'); assert.equal(env.guild.mutations.length, beforeDecline);
  }
});

test('unconfirmed application submission and approval ACKs never save a decision or mutate Discord', async t => {
  for (const deferredFlag of [false, true]) {
    const env = await prepared(t); const id = await openForm(env); let attempts = 0;
    const loseAck = { async deferReply() { attempts++; this.deferred = deferredFlag; throw new Error('Lost defer response'); } };
    const before = env.guild.mutations.length;
    const submission = submit(env, id, 'tester', loseAck); await handle(env, submission);
    assert.equal(attempts, 1); assert.equal(submission.calls.length, 0); assert.equal(env.guild.mutations.length, before);
    assert.equal((await readState(env)).active[USER_ID + ':tester'], undefined);
    await assert.rejects(readRecord(env, id), { code: 'ENOENT' });
    await handle(env, submit(env, id)); const record = await readRecord(env, id);
    const beforeApproval = env.guild.mutations.length;
    const approval = privateInteraction(env, record, 'approve', { ...administrator, ...loseAck });
    await handle(env, approval); assert.equal(attempts, 2); assert.equal(approval.calls.length, 0);
    assert.equal((await readRecord(env, id)).status, 'pending'); assert.equal(env.guild.mutations.length, beforeApproval);
  }
});

test('application rejection before opening a modal remains privately answerable', async t => {
  const env = await prepared(t); const record = await application(env); const before = env.guild.mutations.length;
  const decline = privateInteraction(env, record, 'decline'); await handle(env, decline);
  assert.deepEqual(decline.calls.map(call => call.method), ['reply']); assert.match(allText(decline), /Only server administrators/);
  assert.equal(env.guild.mutations.length, before);
});

test('forms reject another user, source, expired nonce and oversize text without posting private data', async t => {
  const env = await prepared(t);
  const id = await openForm(env);
  for (const changes of [{ user: { id: OTHER_USER_ID } }, { guildId: OTHER_GUILD_ID }, { channelId: '200000000000000012' }, { values: { motivation: 'a'.repeat(LIMITS.motivation + 1) } }]) {
    const submitted = submit(env, id, 'tester', changes);
    await handle(env, submitted);
    assert.match(allText(submitted), /fresh form/);
  }
  env.time += 16 * 60 * 1000;
  const expired = submit(env, id);
  await handle(env, expired);
  assert.match(allText(expired), /expired/);
  assert.equal(creates(env).length, 0);
  assert.equal(env.guild.source.messages.cache.size, 1);
});

test('one application per type, strict private overwrites, own status links and no public form disclosure', async t => {
  const env = await prepared(t);
  const tester = await application(env);
  const creator = await application(env, 'creator');
  assert.equal(creates(env).length, 2);
  const duplicate = interaction(env, 'pc:apply:tester');
  await handle(env, duplicate);
  assert.equal(duplicate.calls.some(call => call.method === 'modal'), false);
  assert.match(allText(duplicate), /already have/);
  for (const record of [tester, creator]) {
    const channel = env.guild.channels.cache.get(record.channelId);
    assert.equal(channel.permissionOverwrites.cache.size, 3);
    assert.equal(channel.permissionsFor(env.guild.roles.everyone).has(P.ViewChannel), false);
    assert.equal(channel.permissionsFor({ id: OTHER_USER_ID }).has(P.ViewChannel), false);
    assert.equal(channel.permissionsFor({ id: USER_ID }).has(P.ViewChannel), true);
    assert.equal(channel.permissionsFor({ id: USER_ID }).has(P.CreatePrivateThreads), false);
  }
  const own = interaction(env, 'pc:apply:mine');
  await handle(env, own);
  assert.match(allText(own), new RegExp(tester.channelId));
  assert.match(allText(own), new RegExp(creator.channelId));
  const other = interaction(env, 'pc:apply:mine', { user: { id: OTHER_USER_ID } });
  await handle(env, other);
  assert.doesNotMatch(allText(other), new RegExp(tester.channelId));
  assert.doesNotMatch(messageText(env.guild.source.messages.cache.first()), /PetTester/);
});

test('only administrators approve; approval grants a single safe role and archives after confirmation', async t => {
  const env = await prepared(t);
  const record = await application(env);
  const unauthorized = privateInteraction(env, record, 'approve');
  await handle(env, unauthorized);
  assert.match(allText(unauthorized), /Only server administrators/);
  assert.equal(roleCreates(env).length, 0);
  const approved = privateInteraction(env, record, 'approve', administrator);
  await handle(env, approved);
  assert.equal(approved.calls[0].method, 'defer');
  const saved = await readRecord(env, record.nonce);
  assert.equal(saved.status, 'approved');
  assert.ok(saved.roleGrantedAt);
  assert.equal(saved.decision.actorId, SECOND_ADMIN_ID);
  assert.equal(roleCreates(env).length, 1);
  assert.equal(roleGrants(env).length, 1);
  assert.equal(Object.keys((await readState(env)).active).length, 0);
  const channel = env.guild.channels.cache.get(record.channelId);
  assert.equal(channel.permissionsFor({ id: USER_ID }).has(P.ViewChannel), true);
  assert.equal(channel.permissionsFor({ id: USER_ID }).has(P.SendMessages), false);
  assert.equal(channel.permissionsFor({ id: USER_ID }).has(P.AttachFiles), false);
  assert.match(messageText(channel.messages.cache.first()), /Approved/);
  await run(env);
  assert.equal(roleGrants(env).length, 1);
});

test('private channel tampering prevents approval before role changes', async t => {
  const env = await prepared(t);
  const record = await application(env);
  env.guild.channels.cache.get(record.channelId).permissionOverwrites.cache.set(OTHER_USER_ID,
    { id: OTHER_USER_ID, type: OverwriteType.Member, allow: new PermissionsBitField(P.ViewChannel), deny: new PermissionsBitField() });
  const approve = privateInteraction(env, record, 'approve', administrator);
  await handle(env, approve);
  assert.match(allText(approve), /PRIVATE_CHANNEL_CONFLICT/);
  assert.equal(roleGrants(env).length, 0);
  assert.equal((await readRecord(env, record.nonce)).status, 'pending');
});

test('privileged or duplicated role names and hierarchy conflicts block grants; manual role changes are preserved', async t => {
  const env = await prepared(t);
  const record = await application(env, 'creator');
  const unsafe = env.guild.addRole('Content Creator', P.Administrator);
  const approval = privateInteraction(env, record, 'approve', administrator);
  await handle(env, approval);
  assert.match(allText(approval), /ROLE_NAME_CONFLICT/);
  assert.equal(roleGrants(env).length, 0);
  assert.equal(unsafe.permissions.bitfield, P.Administrator);
  unsafe.permissions = new PermissionsBitField();
  unsafe.position = 101;
  assert.equal((await run(env)).code, 'ROLE_HIERARCHY');
  assert.equal(roleGrants(env).length, 0);
  unsafe.position = 1;
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await readRecord(env, record.nonce)).status, 'approved');
  assert.equal(roleCreates(env).length, 0);
  env.guild.roles.cache.delete(unsafe.id);
  const second = await application(env, 'creator', OTHER_USER_ID);
  const approveSecond = privateInteraction(env, second, 'approve', administrator);
  await handle(env, approveSecond);
  assert.match(allText(approveSecond), /SAVED_ROLE_UNAVAILABLE/);
  assert.equal(roleCreates(env).length, 0);
});

test('Tester and Creator roles with channel allow or deny permissions remain ungranted until staff resolve the conflict', async t => {
  for (const kind of ['tester', 'creator']) for (const direction of ['allow', 'deny']) {
    const env = await prepared(t);
    const record = await application(env, kind);
    const target = env.guild.addRole(kind === 'tester' ? 'Tester' : 'Content Creator');
    const manual = env.guild.addRole('Manual staff role', P.ManageMessages);
    const member = await env.guild.members.fetch({ user: USER_ID, force: true, cache: false });
    member.roles.cache.set(manual.id, manual);
    const privateArea = env.guild.addChannel({ name: 'Existing private area', type: ChannelType.GuildCategory,
      permissionOverwrites: [
        { id: GUILD_ID, type: OverwriteType.Role, deny: P.ViewChannel },
        { id: manual.id, type: OverwriteType.Role, allow: P.ViewChannel },
        { id: target.id, type: OverwriteType.Role, [direction]: direction === 'allow' ? P.ViewChannel : P.SendMessages },
      ] });
    const approval = privateInteraction(env, record, 'approve', administrator);
    await handle(env, approval);
    assert.match(allText(approval), /ROLE_ACCESS_CONFLICT/);
    assert.equal(roleGrants(env).length, 0);
    assert.equal(roleCreates(env).length, 0);
    assert.equal((await readRecord(env, record.nonce)).status, 'approving');
    assert.equal((await readRecord(env, record.nonce)).roleGrantedAt, null);
    assert.ok(member.roles.cache.has(manual.id));
    assert.equal(member.roles.cache.has(target.id), false);
    assert.equal((await readState(env)).roleIds[kind], target.id);
    // Staff resolve the access conflict themselves. A neutral overwrite is safe;
    // the unrelated staff permission and every manual member role stay intact.
    privateArea.permissionOverwrites.cache.set(target.id, { id: target.id, type: OverwriteType.Role,
      allow: new PermissionsBitField(), deny: new PermissionsBitField() });
    assert.equal((await run(env)).status, 'complete');
    assert.equal((await readRecord(env, record.nonce)).status, 'approved');
    assert.equal(roleGrants(env).length, 1);
    assert.equal(roleCreates(env).length, 0);
    assert.ok(member.roles.cache.has(target.id));
    assert.ok(member.roles.cache.has(manual.id));
    assert.equal(privateArea.permissionOverwrites.cache.get(manual.id).allow.bitfield, P.ViewChannel);
  }
});

test('application grants recheck authoritative channel permissions after the member lookup and preserve retryable intent', async t => {
  for (const failure of ['new-overwrite', 'unavailable-list']) {
    const env = await prepared(t);
    const record = await application(env);
    const channel = env.guild.addChannel({ name: 'Existing private area' });
    const fetchMember = env.guild.members.fetch;
    env.guild.members.fetch = async options => {
      const member = await fetchMember(options);
      if (options.user !== record.userId) return member;
      const roleId = (await readState(env)).roleIds.tester;
      assert.ok(roleId);
      if (failure === 'new-overwrite') channel.permissionOverwrites.cache.set(roleId, {
        id: roleId, type: OverwriteType.Role, allow: new PermissionsBitField(P.ViewChannel), deny: new PermissionsBitField(),
      });
      else env.guild.channelFetchError = Object.assign(new Error('Forbidden'), { status: 403, code: 50013 });
      return member;
    };
    await handle(env, privateInteraction(env, record, 'approve', administrator));
    const saved = await readRecord(env, record.nonce);
    assert.equal(saved.status, 'approving');
    assert.equal(saved.roleGrantedAt, null);
    assert.equal(roleGrants(env).length, 0);
    assert.equal(roleCreates(env).length, 1);
    const roleId = (await readState(env)).roleIds.tester;
    env.guild.members.fetch = fetchMember;
    env.guild.channelFetchError = null;
    channel.permissionOverwrites.cache.clear();
    assert.equal((await run(env)).status, 'complete');
    assert.equal((await readState(env)).roleIds.tester, roleId);
    assert.equal(roleCreates(env).length, 1);
    assert.equal(roleGrants(env).length, 1);
  }
});

test('application grants reject guild privilege and hierarchy changes during member lookup without losing the approved intent', async t => {
  for (const change of ['privilege', 'hierarchy']) {
    const env = await prepared(t); const record = await application(env);
    const target = env.guild.addRole('Tester'); const position = target.position;
    const fetchMember = env.guild.members.fetch;
    env.guild.members.fetch = async options => {
      const member = await fetchMember(options);
      if (options.user !== record.userId) return member;
      if (change === 'privilege') target.permissions.add(P.Administrator); else target.position = 101;
      return member;
    };
    const approval = privateInteraction(env, record, 'approve', administrator); await handle(env, approval);
    assert.match(allText(approval), change === 'privilege' ? /ROLE_NAME_CONFLICT/ : /ROLE_HIERARCHY/);
    assert.equal(roleGrants(env).length, 0); assert.equal(roleCreates(env).length, 0);
    const pending = await readRecord(env, record.nonce); assert.equal(pending.status, 'approving'); assert.equal(pending.roleGrantedAt, null);
    assert.equal((await readState(env)).roleIds.tester, target.id);
    env.guild.members.fetch = fetchMember; target.permissions = new PermissionsBitField(); target.position = position;
    assert.equal((await run(env)).status, 'complete'); assert.equal((await readRecord(env, record.nonce)).status, 'approved');
    assert.equal(roleGrants(env).length, 1); assert.equal(roleCreates(env).length, 0);
    assert.equal((await readState(env)).roleIds.tester, target.id);
  }
});

test('malformed channel overwrites cannot establish application role safety', async t => {
  for (const invalid of ['missing-cache', 'wrong-type', 'invalid-bits']) {
    const env = await prepared(t);
    const record = await application(env);
    const target = env.guild.addRole('Tester');
    const channel = env.guild.addChannel({ name: 'Existing channel' });
    if (invalid === 'missing-cache') channel.permissionOverwrites = {};
    else channel.permissionOverwrites.cache.set(target.id, { id: target.id,
      type: invalid === 'wrong-type' ? OverwriteType.Member : OverwriteType.Role,
      allow: invalid === 'invalid-bits' ? { bitfield: 0 } : new PermissionsBitField(), deny: new PermissionsBitField() });
    const approval = privateInteraction(env, record, 'approve', administrator);
    await handle(env, approval);
    assert.match(allText(approval), /ROLE_STATE_UNCERTAIN/);
    assert.equal(roleGrants(env).length, 0);
    assert.equal(roleCreates(env).length, 0);
    assert.equal((await readRecord(env, record.nonce)).roleGrantedAt, null);
  }
});

test('lost channel and summary creation responses reconcile exact markers and never duplicate POSTs', async t => {
  const env = await prepared(t);
  env.guild.loseCategoryResponseOnce = true;
  const id = await openForm(env);
  await handle(env, submit(env, id));
  assert.equal((await readRecord(env, id)).status, 'preparing');
  env.guild.loseChannelResponseOnce = true;
  assert.equal((await run(env)).status, 'pending');
  env.guild.loseSummaryResponseOnce = true;
  assert.equal((await run(env)).status, 'pending');
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await readRecord(env, id)).status, 'pending');
  assert.equal(creates(env).length, 1);
  assert.equal(env.guild.mutations.filter(item => item.method === 'channel.create' && item.options.type === ChannelType.GuildCategory).length, 1);
  assert.equal(env.guild.mutations.filter(item => item.method === 'send' && item.channelId !== SOURCE_ID).length, 1);
});

test('lost role create and grant responses reconcile; archive recovery does not grant again', async t => {
  const env = await prepared(t);
  const record = await application(env);
  env.guild.loseRoleCreateOnce = true;
  await handle(env, privateInteraction(env, record, 'approve', administrator));
  assert.equal((await readRecord(env, record.nonce)).status, 'approving');
  env.guild.loseRoleGrantOnce = true;
  env.guild.loseChannelEditResponseOnce = true;
  assert.equal((await run(env)).status, 'pending');
  const partial = await readRecord(env, record.nonce);
  assert.equal(partial.status, 'approving');
  assert.ok(partial.roleGrantedAt);
  assert.equal(roleGrants(env).length, 1);
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await readRecord(env, record.nonce)).status, 'approved');
  assert.equal(roleCreates(env).length, 1);
  assert.equal(roleGrants(env).length, 1);
});

test('an uncertain absent role create is never blindly retried', async t => {
  const env = await prepared(t);
  const record = await application(env);
  env.guild.roleCreateUncertainOnce = true;
  await handle(env, privateInteraction(env, record, 'approve', administrator));
  assert.equal((await run(env)).code, 'ROLE_CREATE_UNCERTAIN');
  assert.equal((await run(env)).code, 'ROLE_CREATE_UNCERTAIN');
  assert.equal(roleCreates(env).length, 1);
  assert.equal(roleGrants(env).length, 0);
  assert.equal((await readRecord(env, record.nonce)).status, 'approving');
});

test('decline uses a bound private reason modal, refuses non-admins and archives without granting roles', async t => {
  const env = await prepared(t);
  const record = await application(env);
  const forbidden = privateInteraction(env, record, 'decline');
  await handle(env, forbidden);
  assert.match(allText(forbidden), /Only server administrators/);
  env.guild.ioGuard = () => { throw new Error('No network before decline modal'); };
  const click = privateInteraction(env, record, 'decline', administrator);
  await handle(env, click);
  delete env.guild.ioGuard;
  const modal = click.calls.find(call => call.method === 'modal').payload;
  const fields = new ModalSubmitFields([{ type: ComponentType.Label, component: { type: ComponentType.TextInput,
    customId: 'reason', value: 'Please include a clearer content example next time.' } }]);
  const submitted = privateInteraction(env, record, 'unused', { ...administrator, customId: modal.custom_id,
    isButton: () => false, isModalSubmit: () => true, fields });
  await handle(env, submitted);
  assert.equal((await readRecord(env, record.nonce)).status, 'declined');
  assert.equal(roleGrants(env).length, 0);
  assert.equal(Object.keys((await readState(env)).active).length, 0);
  assert.match(messageText(env.guild.channels.cache.get(record.channelId).messages.cache.first()), /clearer content example/);
  const replay = privateInteraction(env, record, 'unused', { ...administrator, customId: modal.custom_id,
    isButton: () => false, isModalSubmit: () => true, fields });
  await handle(env, replay);
  assert.match(allText(replay), /fresh form/);
});

test('approval remains pending when PUT is rejected and recovers without marking an ungranted role approved', async t => {
  const env = await prepared(t);
  const record = await application(env);
  env.guild.rejectRoleGrantOnce = Object.assign(new Error('Forbidden'), { status: 403, code: 50013 });
  await handle(env, privateInteraction(env, record, 'approve', administrator));
  const partial = await readRecord(env, record.nonce);
  assert.equal(partial.status, 'approving');
  assert.equal(partial.roleGrantedAt, null);
  assert.equal(env.guild.channels.cache.get(record.channelId).permissionsFor({ id: USER_ID }).has(P.SendMessages), true);
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await readRecord(env, record.nonce)).status, 'approved');
  assert.equal(roleCreates(env).length, 1);
  assert.equal(roleGrants(env).length, 2);
});

test('completed decision with a failed index cleanup recovers without another role grant', async t => {
  const env = await prepared(t);
  const record = await application(env);
  const originalRename = fs.rename;
  let failCleanup = true;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (failCleanup && to === path.join(env.dataDir, 'applications.json')) {
      const candidate = JSON.parse(await fs.readFile(from, 'utf8'));
      if (!candidate.active[USER_ID + ':tester']) throw Object.assign(new Error('Simulated disk failure'), { code: 'EIO' });
    }
    return originalRename(from, to);
  });
  await handle(env, privateInteraction(env, record, 'approve', administrator));
  assert.equal((await readRecord(env, record.nonce)).status, 'approved');
  assert.equal((await readState(env)).active[USER_ID + ':tester'], record.nonce);
  failCleanup = false;
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await readState(env)).active[USER_ID + ':tester'], undefined);
  assert.equal(roleGrants(env).length, 1);
});

test('verified private applications can be reviewed after the public source channel is deleted without replacing it', async t => {
  for (const decision of ['approve', 'decline']) {
    const env = await prepared(t); const record = await application(env);
    const channel = env.guild.channels.cache.get(record.channelId);
    const evidence = channel.addMessage({ content: 'Private follow-up evidence' }, USER_ID);
    const createsBefore = creates(env).length;
    const sendsBefore = env.guild.mutations.filter(item => item.method === 'send').length;
    env.guild.channels.cache.delete(SOURCE_ID);
    if (decision === 'approve') await handle(env, privateInteraction(env, record, 'approve', administrator));
    else {
      const click = privateInteraction(env, record, 'decline', administrator); await handle(env, click);
      const modal = click.calls.find(call => call.method === 'modal').payload;
      const fields = new ModalSubmitFields([{ type: ComponentType.Label, component: { type: ComponentType.TextInput,
        customId: 'reason', value: 'Please include a clearer content sample in a future application.' } }]);
      await handle(env, privateInteraction(env, record, 'unused', { ...administrator, customId: modal.custom_id,
        isButton: () => false, isModalSubmit: () => true, fields }));
    }
    assert.equal((await readRecord(env, record.nonce)).status, decision === 'approve' ? 'approved' : 'declined');
    assert.equal(channel.permissionsFor({ id: USER_ID }).has(P.SendMessages), false);
    assert.equal(channel.messages.cache.get(evidence.id), evidence);
    assert.equal(Object.keys((await readState(env)).active).length, 0);
    assert.equal(roleGrants(env).length, decision === 'approve' ? 1 : 0);
    assert.equal((await run(env)).code, 'SAVED_CHANNEL_UNAVAILABLE');
    assert.equal(creates(env).length, createsBefore);
    assert.equal(env.guild.mutations.filter(item => item.method === 'send').length, sendsBefore);
  }
});

test('lost archive responses recover after public-channel deletion without granting an application role again', async t => {
  const env = await prepared(t); const record = await application(env);
  env.guild.loseChannelEditResponseOnce = true;
  await handle(env, privateInteraction(env, record, 'approve', administrator));
  assert.equal((await readRecord(env, record.nonce)).status, 'approving');
  assert.equal(roleGrants(env).length, 1);
  env.guild.channels.cache.delete(SOURCE_ID);
  const permissionEdits = env.guild.mutations.filter(item => item.method === 'channel.edit').length;
  assert.equal((await run(env)).code, 'SAVED_CHANNEL_UNAVAILABLE');
  assert.equal((await readRecord(env, record.nonce)).status, 'approved');
  assert.equal(roleGrants(env).length, 1);
  assert.equal(env.guild.mutations.filter(item => item.method === 'channel.edit').length, permissionEdits);
});

test('public-source loss never relaxes application privacy or permits a role grant from an exposed ticket', async t => {
  const env = await prepared(t); const record = await application(env);
  env.guild.channels.cache.delete(SOURCE_ID);
  env.guild.channels.cache.get(record.channelId).permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
  const approval = privateInteraction(env, record, 'approve', administrator); await handle(env, approval);
  assert.match(allText(approval), /PRIVATE_CHANNEL_CONFLICT/);
  assert.equal((await readRecord(env, record.nonce)).status, 'pending');
  assert.equal(roleGrants(env).length, 0); assert.equal(roleCreates(env).length, 0);
});

test('a slow role grant cannot block another member from opening a modal', async t => {
  const env = await prepared(t);
  const record = await application(env);
  let release;
  let started;
  const gate = new Promise(resolve => { release = resolve; });
  const waiting = new Promise(resolve => { started = resolve; });
  env.guild.beforeRoleAdd = async () => { started(); await gate; };
  const operation = handle(env, privateInteraction(env, record, 'approve', administrator));
  t.after(release);
  await waiting;
  const modalId = await openForm(env, 'creator', OTHER_USER_ID);
  assert.match(modalId, /^[a-f0-9]{24}$/);
  release();
  await operation;
  assert.equal((await readRecord(env, record.nonce)).status, 'approved');
});

test('a missing index with surviving records fails closed instead of losing application slots', async t => {
  const env = await prepared(t);
  const record = await application(env);
  await fs.unlink(path.join(env.dataDir, 'applications.json'));
  const before = env.guild.mutations.length;
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.equal(env.guild.mutations.length, before);
  await assert.rejects(fs.access(path.join(env.dataDir, 'applications.json')), { code: 'ENOENT' });
  assert.equal((await readRecord(env, record.nonce)).status, 'pending');
});

test('a pre-index record from a failed reservation cannot resurrect after its bound form expires', async t => {
  const env = await prepared(t);
  const id = await openForm(env);
  const originalRename = fs.rename;
  let rejectReservation = true;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (rejectReservation && to === path.join(env.dataDir, 'applications.json')) {
      const state = JSON.parse(await fs.readFile(from, 'utf8'));
      if (state.active[USER_ID + ':tester']) throw Object.assign(new Error('Reservation disk failure'), { code: 'EIO' });
    }
    return originalRename(from, to);
  });
  await handle(env, submit(env, id));
  assert.equal((await readRecord(env, id)).status, 'preparing');
  assert.equal(creates(env).length, 0);
  rejectReservation = false;
  env.time += 16 * 60 * 1000;
  assert.equal((await run(env)).status, 'complete');
  const stale = submit(env, id);
  await handle(env, stale);
  assert.match(allText(stale), /fresh form/);
  const replacement = await application(env);
  assert.notEqual(replacement.nonce, id);
  assert.equal(creates(env).length, 1);
  assert.equal((await readRecord(env, id)).status, 'preparing');
});

test('new application decisions reject administrator revocation during source reads, unknown members and uncertain authority', async t => {
  for (const action of ['approve', 'decline']) for (const failure of ['revoked', 'unknown-member', 'uncertain']) {
    const env = await prepared(t);
    const record = await application(env);
    const event = await decisionEvent(env, record, action);
    const channel = env.guild.channels.cache.get(record.channelId);
    const fetch = channel.messages.fetch;
    let sourceRead = false;
    channel.messages.fetch = async options => {
      const message = await fetch(options);
      sourceRead = true;
      if (failure === 'revoked') {
        env.guild.currentOwnerId = USER_ID;
        env.guild.administrators.delete(SECOND_ADMIN_ID);
      }
      return message;
    };
    if (failure === 'unknown-member') env.guild.unknownMembers = new Set([SECOND_ADMIN_ID]);
    if (failure === 'uncertain') env.guild.authorityError = Object.assign(new Error('PRIVATE_AUTHORITY_RESPONSE'), { code: 'ECONNRESET' });
    const mutations = env.guild.mutations.length;
    env.guild.ioGuard = () => assert.equal(event.deferred, true);
    await handle(env, event);
    assert.equal(sourceRead, true);
    assert.equal(event.memberPermissions.has(P.Administrator), true);
    assert.equal(event.calls[0].method, 'defer');
    assert.match(allText(event), failure === 'uncertain' ? /could not be verified/ : /no longer have current server administrator access/);
    assert.equal(allText(event).includes('PRIVATE_AUTHORITY_RESPONSE'), false);
    assert.deepEqual(await readRecord(env, record.nonce), record);
    assert.equal(env.guild.mutations.length, mutations);
    assert.equal(roleCreates(env).length, 0); assert.equal(roleGrants(env).length, 0);
  }
});

test('an application private surface changed during the fresh reviewer lookup cannot acquire a saved decision', async t => {
  const env = await prepared(t);
  const record = await application(env);
  const channel = env.guild.channels.cache.get(record.channelId);
  const fetchMember = env.guild.members.fetch;
  env.guild.members.fetch = async options => {
    const member = await fetchMember(options);
    if (options.user === SECOND_ADMIN_ID) channel.permissionOverwrites.cache.set(OTHER_USER_ID,
      { id: OTHER_USER_ID, type: OverwriteType.Member, allow: new PermissionsBitField(P.ViewChannel), deny: new PermissionsBitField() });
    return member;
  };
  const event = privateInteraction(env, record, 'approve', administrator);
  const mutations = env.guild.mutations.length;
  await handle(env, event);
  assert.match(allText(event), /PRIVATE_CHANNEL_CONFLICT/);
  assert.deepEqual(await readRecord(env, record.nonce), record);
  assert.equal(env.guild.mutations.length, mutations); assert.equal(roleGrants(env).length, 0);
});

test('a durably approved application recovers its role delivery after the reviewer loses authority', async t => {
  const env = await prepared(t);
  const record = await application(env);
  env.guild.rejectRoleGrantOnce = Object.assign(new Error('Temporary grant failure'), { status: 503 });
  await handle(env, privateInteraction(env, record, 'approve', administrator));
  const pending = await readRecord(env, record.nonce);
  assert.equal(pending.status, 'approving'); assert.equal(pending.decision.actorId, SECOND_ADMIN_ID);
  const reads = env.guild.authorityReads.length;
  env.guild.currentOwnerId = USER_ID; env.guild.administrators.delete(SECOND_ADMIN_ID);
  env.guild.authorityError = new Error('Already committed approval must not become a new authorization request.');
  assert.equal((await run(env)).status, 'complete');
  const saved = await readRecord(env, record.nonce);
  assert.equal(saved.status, 'approved'); assert.deepEqual(saved.decision, pending.decision);
  assert.equal(env.guild.authorityReads.length, reads);
  assert.equal(roleCreates(env).length, 1);
  assert.equal(env.guild.memberRecords.get(USER_ID).roles.cache.has((await readState(env)).roleIds.tester), true);
});

test('inconsistent active application slots cannot disclose another user or application kind through Already active', async t => {
  for (const wrong of ['user', 'kind']) {
    const env = await prepared(t);
    const record = await application(env, wrong === 'kind' ? 'creator' : 'tester', wrong === 'user' ? OTHER_USER_ID : USER_ID);
    const state = await readState(env);
    delete state.active[record.userId + ':' + record.kind];
    state.active[USER_ID + ':tester'] = record.nonce;
    state.latest[USER_ID + ':tester'] = record.nonce;
    const filename = path.join(env.dataDir, 'applications.json');
    await fs.writeFile(filename, JSON.stringify(state));
    const event = interaction(env, 'pc:apply:tester');
    await handle(env, event);
    assert.equal(event.calls.some(call => call.method === 'modal'), false);
    assert.equal(allText(event).includes(record.channelId), false);
    assert.equal(allText(event).includes('already have an application'), false);
    assert.deepEqual(await readState(env), state);
  }
});

test('My Applications checks exact saved private channels and summaries before offering current status or a link', async t => {
  for (const change of ['channel', 'category', 'summary', 'privacy', 'topic', 'message-owner', 'message-id', 'network']) {
    const env = await prepared(t); const record = await application(env); const state = await readState(env);
    const channel = env.guild.channels.cache.get(record.channelId);
    const originalRecord = await fs.readFile(path.join(env.dataDir, 'applications', 'records', record.nonce + '.json'), 'utf8');
    const originalIndex = await fs.readFile(path.join(env.dataDir, 'applications.json'), 'utf8');
    if (change === 'channel') env.guild.channels.cache.delete(channel.id);
    if (change === 'category') env.guild.channels.cache.delete(state.categoryId);
    if (change === 'summary') channel.messages.cache.clear();
    if (change === 'privacy') channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
    if (change === 'topic') channel.topic = 'Another private application';
    if (change === 'message-owner') channel.messages.cache.get(record.messageId).author.id = OTHER_USER_ID;
    if (change === 'message-id') {
      const message = channel.messages.cache.get(record.messageId);
      channel.messages.fetch = async () => ({ ...message, id: '400000000000000999' });
    }
    if (change === 'network') env.guild.channelFetchError = new Error('Private transport failure');
    const before = env.guild.mutations.length;
    const click = interaction(env, 'pc:apply:mine'); env.guild.ioGuard = () => assert.equal(click.deferred, true);
    await handle(env, click);
    const text = allText(click);
    assert.doesNotMatch(text, new RegExp(record.channelId), change);
    assert.doesNotMatch(text, /Pending review|Private transport|PetTester/, change);
    assert.match(text, /no longer available|changed and could not be verified|could not be checked/, change);
    assert.equal(env.guild.mutations.length, before, change);
    assert.equal(await fs.readFile(path.join(env.dataDir, 'applications', 'records', record.nonce + '.json'), 'utf8'), originalRecord);
    assert.equal(await fs.readFile(path.join(env.dataDir, 'applications.json'), 'utf8'), originalIndex);
  }
});

test('an unavailable application does not hide the other verified own application and discovery makes no writes', async t => {
  const env = await prepared(t); const tester = await application(env); const creator = await application(env, 'creator');
  env.guild.channels.cache.delete(tester.channelId);
  env.guild.members.me.permissions.remove(P.ManageRoles);
  let writes = 0;
  t.mock.method(fs, 'writeFile', async () => { writes++; throw new Error('Discovery may not write state.'); });
  const click = interaction(env, 'pc:apply:mine'); await handle(env, click);
  const text = allText(click);
  assert.match(text, /no longer available/); assert.doesNotMatch(text, new RegExp(tester.channelId));
  assert.match(text, new RegExp(creator.channelId)); assert.match(text, /Content Creator.*Pending review/);
  assert.equal(writes, 0);
});

test('application discovery rechecks privacy after summary reads and defers already-active lookups before network work', async t => {
  const env = await prepared(t); const record = await application(env); const channel = env.guild.channels.cache.get(record.channelId);
  const fetch = channel.messages.fetch;
  channel.messages.fetch = async query => {
    const message = await fetch(query);
    channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
    return message;
  };
  const click = interaction(env, 'pc:apply:tester'); env.guild.ioGuard = () => assert.equal(click.deferred, true);
  await handle(env, click);
  assert.deepEqual(click.calls.map(call => call.method), ['defer', 'edit']);
  assert.match(allText(click), /changed and could not be verified/);
  assert.doesNotMatch(allText(click), new RegExp(record.channelId));
  let reads = 0;
  env.guild.ioGuard = () => { reads++; };
  const uncertain = interaction(env, 'pc:apply:tester', { async deferReply(payload) {
    this.calls.push({ method: 'defer-attempt', payload }); throw new Error('Lost initial defer');
  } });
  await handle(env, uncertain);
  assert.deepEqual(uncertain.calls.map(call => call.method), ['defer-attempt']);
  assert.equal(reads, 0);
});

test('a decline revalidates its form, expiry and exact active reservation after remote reviewer checks', { timeout: 5000 }, async t => {
  for (const change of ['expired', 'replacement', 'kind', 'application', 'source', 'slot', 'latest']) {
    const env = await prepared(t);
    const record = await application(env);
    const event = await decisionEvent(env, record, 'decline');
    const beforeRecord = await readRecord(env, record.nonce);
    const mutations = env.guild.mutations.length;
    const originalFetch = env.guild.fetch;
    let afterChange;
    let changed = false;
    env.guild.fetch = async (...args) => {
      if (!changed) {
        changed = true;
        if (change === 'expired') env.time += 16 * 60 * 1000;
        else if (change === 'replacement') {
          // This modal must be able to acquire the local state queue while the
          // older decline is waiting for a network-bound authority response.
          await openForm(env, 'creator', SECOND_ADMIN_ID);
        } else {
          const state = await readState(env);
          const form = state.forms[SECOND_ADMIN_ID];
          if (change === 'kind') { form.kind = 'creator'; form.applicationNonce = null; }
          if (change === 'application') form.applicationNonce = 'f'.repeat(24);
          if (change === 'source') form.channelId = SOURCE_ID;
          if (change === 'slot') delete state.active[USER_ID + ':tester'];
          if (change === 'latest') state.latest[USER_ID + ':tester'] = 'e'.repeat(24);
          await fs.writeFile(path.join(env.dataDir, 'applications.json'), JSON.stringify(state));
        }
        afterChange = await fs.readFile(path.join(env.dataDir, 'applications.json'), 'utf8');
      }
      return originalFetch(...args);
    };
    await handle(env, event);
    assert.equal(changed, true, change);
    assert.deepEqual(await readRecord(env, record.nonce), beforeRecord, change);
    assert.equal(await fs.readFile(path.join(env.dataDir, 'applications.json'), 'utf8'), afterChange, change);
    assert.equal(env.guild.mutations.length, mutations, change);
    assert.match(allText(event), change === 'expired' ? /expired/ : change === 'slot' || change === 'latest' ? /STATE_INVALID/ : /fresh form/, change);
  }
});

test('a decline refuses an already missing active slot without saving a decision or consuming its form', async t => {
  const env = await prepared(t);
  const record = await application(env);
  const event = await decisionEvent(env, record, 'decline');
  const state = await readState(env); delete state.active[USER_ID + ':tester'];
  await fs.writeFile(path.join(env.dataDir, 'applications.json'), JSON.stringify(state));
  const mutations = env.guild.mutations.length;
  await handle(env, event);
  assert.match(allText(event), /STATE_INVALID/);
  assert.deepEqual(await readRecord(env, record.nonce), record);
  assert.deepEqual(await readState(env), state);
  assert.equal(env.guild.mutations.length, mutations);
});

test('a decline whose form-consumption write fails retains its one saved decision for recovery', async t => {
  const env = await prepared(t);
  const record = await application(env);
  const event = await decisionEvent(env, record, 'decline');
  const originalRename = fs.rename;
  let rejectConsumption = true;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (rejectConsumption && to === path.join(env.dataDir, 'applications.json')) {
      const state = JSON.parse(await fs.readFile(from, 'utf8'));
      if (!state.forms[SECOND_ADMIN_ID]) throw Object.assign(new Error('Synthetic consumption failure'), { code: 'EIO' });
    }
    return originalRename(from, to);
  });
  const mutations = env.guild.mutations.length;
  await handle(env, event);
  const pending = await readRecord(env, record.nonce);
  assert.equal(pending.status, 'declining');
  assert.equal(pending.decision.actorId, SECOND_ADMIN_ID);
  assert.equal((await readState(env)).active[USER_ID + ':tester'], record.nonce);
  assert.ok((await readState(env)).forms[SECOND_ADMIN_ID]);
  assert.equal(env.guild.mutations.length, mutations);
  rejectConsumption = false;
  env.time += 1000;
  env.client = makeClient([env.guild]);
  assert.equal((await run(env)).status, 'complete');
  const completed = await readRecord(env, record.nonce);
  assert.equal(completed.status, 'declined');
  assert.deepEqual(completed.decision, pending.decision);
  assert.equal((await readState(env)).active[USER_ID + ':tester'], undefined);
  assert.equal(roleGrants(env).length, 0);
  const replay = await decisionEvent(env, { ...record }, 'approve');
  await handle(env, replay);
  assert.deepEqual((await readRecord(env, record.nonce)).decision, pending.decision);
});

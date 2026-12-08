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
const { buildApplicationPanel, buildApplicationModal, buildApplicationSummary, APPLICATION_LIMITS: LIMITS, APPLICATION_FIELDS: FIELDS } = require('../bot/application-content.cjs');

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
  const env = { dataDir, guild, client: makeClient([guild]), time: Date.now() };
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
  return { client: env.client, guildId: GUILD_ID, guild: env.guild, channelId: SOURCE_ID, channel: env.guild.source,
    user: { id: USER_ID }, memberPermissions: new PermissionsBitField(), message: env.guild.source.messages.cache.first(),
    customId, deferred: false, replied: false, calls, isButton: () => true, isModalSubmit: () => false,
    async showModal(modal) { assert.equal(this.deferred || this.replied, false); calls.push({ method: 'modal', payload: modal.toJSON() }); this.replied = true; },
    async deferReply(payload) { assert.ok(Number(payload.flags) & MessageFlags.Ephemeral); this.deferred = true; calls.push({ method: 'defer', payload }); },
    async editReply(payload) { assert.equal(this.deferred, true); assert.equal(Number(payload.flags) & MessageFlags.Ephemeral, 0); validateV2(payload); calls.push({ method: 'edit', payload }); this.replied = true; },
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

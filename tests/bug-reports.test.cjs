'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const {
  Collection, ChannelType, ComponentType, MessageFlags, MessageFlagsBitField,
  PermissionsBitField, PermissionFlagsBits: P, OverwriteType, ModalSubmitFields, createComponentBuilder,
} = require('../bot/node_modules/discord.js');
const { provisionBugReports, handleBugReportInteraction } = require('../bot/bug-reports.cjs');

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

function makeGuild(id = GUILD_ID) {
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
  guild.ownerId = SECOND_ADMIN_ID;
  everyone.guild = guild;
  guild.administrators = new Set([OTHER_USER_ID, SECOND_ADMIN_ID]);
  guild.authorityReads = [];
  guild.fetch = async () => {
    guild.ioGuard?.(); guild.authorityReads.push('guild');
    if (guild.authorityError) throw guild.authorityError;
    return { id, ownerId: guild.currentOwnerId ?? guild.ownerId };
  };
  guild.roles.fetch = async () => {
    guild.ioGuard?.(); guild.authorityReads.push('roles'); return new Collection(guild.roles.cache);
  };
  guild.members.fetch = async options => {
    guild.ioGuard?.(); guild.authorityReads.push('member');
    assert.deepEqual(options, { user: options.user, force: true, cache: false });
    if (guild.unknownMembers?.has(options.user)) throw Object.assign(new Error('Unknown Member'), { code: 10007, status: 404 });
    return { id: options.user, guild, user: { id: options.user, bot: false },
      permissions: new PermissionsBitField(guild.administrators.has(options.user) ? P.Administrator : 0n) };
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
      delete() { throw new Error('Reports must be archived, never deleted.'); },
    };
    channel.permissionOverwrites.set = async raw => channel.edit({ permissionOverwrites: raw });
    channel.permissionOverwrites.edit = async (target, changes, editOptions) => {
      assert.equal(editOptions?.type, OverwriteType.Member, 'Closing a report must identify its uncached opener as a member overwrite.');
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
        delete() { throw new Error('Report messages must not be deleted.'); },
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
  guild.source = guild.addChannel({ id: SOURCE_ID, name: 'bug-reports' });
  return guild;
}

function makeClient(guilds) {
  const client = { user: { id: BOT_ID }, token: 'test-token-never-send-to-cdn', guilds: { cache: new Collection(guilds.map(guild => [guild.id, guild])) } };
  for (const guild of guilds) guild.client = client;
  return client;
}
async function environment(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pet-crackers-bugs-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const guild = makeGuild();
  const env = { dataDir, guild, client: makeClient([guild]), time: Date.now(), downloads: [], fileBytes: new Map(), nextInteraction: 700000000000000000n };
  await fs.writeFile(path.join(dataDir, 'server-layout.json'), JSON.stringify({ schema: 1, guildId: GUILD_ID, categoryIds: {}, channelIds: { 'bug-reports': SOURCE_ID }, completedVersion: null }));
  env.fetchImpl = async (url, init = {}) => {
    guild.ioGuard?.();
    const address = String(url);
    assert.ok(['cdn.discordapp.com', 'media.discordapp.net'].includes(new URL(address).hostname));
    assert.equal(init.redirect, 'error');
    const headers = new Headers(init.headers || {});
    assert.equal(headers.get('authorization'), null);
    assert.equal(headers.get('cookie'), null);
    assert.equal(headers.get('accept-encoding'), 'identity');
    assert.notEqual(init.credentials, 'include');
    assert.equal(init.body, undefined);
    assert.equal(address.includes(env.client.token), false);
    env.downloads.push(address);
    if (env.downloadResponse) return env.downloadResponse(address);
    const bytes = env.fileBytes.get(address);
    assert.ok(bytes, 'Only the submitted attachment URLs may be downloaded.');
    const response = new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
    Object.defineProperty(response, 'url', { value: address });
    return response;
  };
  return env;
}
const options = env => ({ dataDir: env.dataDir, fetchImpl: env.fetchImpl, now: () => env.time });
const run = env => provisionBugReports(env.client, options(env));
const handle = (env, interaction) => handleBugReportInteraction(interaction, options(env));
const readState = env => fs.readFile(path.join(env.dataDir, 'bug-reports.json'), 'utf8').then(JSON.parse);
const readReport = (env, nonce) => fs.readFile(path.join(env.dataDir, 'bug-reports', 'reports', nonce + '.json'), 'utf8').then(JSON.parse);
const ticketCreates = env => env.guild.mutations.filter(item => item.method === 'channel.create' && item.options.type === ChannelType.GuildText);
const ticketSends = env => env.guild.mutations.filter(item => item.method === 'send' && item.channelId !== SOURCE_ID);

function interaction(env, customId, changes = {}) {
  const calls = [];
  let acknowledge;
  const acknowledged = new Promise(resolve => { acknowledge = resolve; });
  return {
    id: (++env.nextInteraction).toString(), client: env.client, guildId: GUILD_ID, guild: env.guild, channelId: SOURCE_ID, channel: env.guild.source,
    user: { id: USER_ID }, memberPermissions: new PermissionsBitField(),
    message: env.guild.source.messages.cache.first(), customId, deferred: false, replied: false, calls, acknowledged,
    isButton: () => true, isModalSubmit: () => false, isFromMessage: () => true,
    async showModal(modal) { assert.equal(this.deferred || this.replied, false); calls.push({ method: 'modal', payload: modal.toJSON?.() || modal }); this.replied = true; acknowledge(true); },
    async deferReply(payload) { assert.ok(Number(payload.flags) & MessageFlags.Ephemeral); this.deferred = true; calls.push({ method: 'defer', payload }); acknowledge(true); },
    async editReply(payload) { assert.ok(this.deferred); assert.equal(Number(payload.flags || 0) & MessageFlags.Ephemeral, 0); calls.push({ method: 'edit', payload }); this.replied = true; },
    async reply(payload) { assert.ok(Number(payload.flags) & MessageFlags.Ephemeral); calls.push({ method: 'reply', payload }); this.replied = true; acknowledge(true); },
    ...changes,
  };
}
async function openForm(env, userId = USER_ID) {
  const opening = interaction(env, 'pc:bugs:report', { user: { id: userId } });
  assert.equal(await handle(env, opening), true);
  const modal = opening.calls.find(call => call.method === 'modal');
  assert.ok(modal, 'An eligible report button must open a true modal.');
  return modal.payload.custom_id.slice('pc:bugs:submit:'.length);
}
function submit(env, nonce, changes = {}, files = []) {
  const values = { title: 'The menu stops responding', happened: 'The menu remains frozen on desktop.', steps: 'Open the menu and press Back.', expected: 'The menu should close.', ...changes.values };
  const components = Object.entries(values).map(([customId, value]) => ({ type: ComponentType.Label, component: { type: ComponentType.TextInput, customId, value } }));
  components.push({ type: ComponentType.Label, component: { type: ComponentType.FileUpload, customId: 'files', values: files.map(file => file.id), attachments: new Collection(files.map(file => [file.id, file])) } });
  return interaction(env, 'pc:bugs:submit:' + nonce, { isButton: () => false, isModalSubmit: () => true, fields: new ModalSubmitFields(components), ...changes });
}
function attachment(env, id = '600000000000000001', bytes = Buffer.from('report evidence')) {
  const file = { id, name: 'screenshot.png', size: bytes.length, contentType: 'image/png', url: 'https://cdn.discordapp.com/attachments/' + SOURCE_ID + '/' + id + '/screenshot.png' };
  env.fileBytes.set(file.url, bytes);
  return file;
}
async function prepared(t) {
  const env = await environment(t);
  assert.equal((await run(env)).status, 'complete');
  return env;
}

test('bug Visit Game uses only the same verified game binding and keeps replies private', async t => {
  const env = await prepared(t);
  const updatesId = '200000000000000006';
  await fs.writeFile(path.join(env.dataDir, 'server-layout.json'), JSON.stringify({ schema: 1, guildId: GUILD_ID,
    categoryIds: {}, channelIds: { 'bug-reports': SOURCE_ID, updates: updatesId }, completedVersion: null }));
  const state = { schema: 1, version: 'pet-crackers-game-stats-1', guildId: GUILD_ID, channelId: updatesId,
    botId: BOT_ID, configRevision: 1,
    config: { placeId: '45678', universeId: '12345', rootPlaceId: '45678', connectedBy: USER_ID, connectedAt: env.time },
    snapshot: null, lastAttemptAt: env.time, nextFetchAt: env.time + 120000, failures: 0, lastError: null };
  await fs.writeFile(path.join(env.dataDir, 'game-stats.json'), JSON.stringify(state));
  const clicked = interaction(env, 'pc:bugs:visit_game');
  assert.equal(await handle(env, clicked), true);
  assert.deepEqual(clicked.calls.map(call => call.method), ['defer', 'edit']);
  const payload = clicked.calls.at(-1).payload;
  validateV2(payload);
  assert.match(JSON.stringify(payload), /https:\/\/www\.roblox\.com\/games\/45678/);
  assert.equal(env.downloads.length, 0);

  state.botId = OTHER_USER_ID;
  await fs.writeFile(path.join(env.dataDir, 'game-stats.json'), JSON.stringify(state));
  const foreign = interaction(env, 'pc:bugs:visit_game');
  assert.equal(await handle(env, foreign), true);
  assert.equal(foreign.calls.at(-1).payload.content, 'Game will be available soon.');
});

const administrator = userId => ({ user: { id: userId }, memberPermissions: new PermissionsBitField([P.Administrator]) });
function ticketInteraction(env, report, route, changes = {}) {
  const channel = env.guild.channels.cache.get(report.channelId);
  return interaction(env, 'pc:bugs:' + route + ':' + report.nonce, {
    channelId: channel.id, channel, message: channel.messages.cache.get(report.messageId), ...changes,
  });
}
async function openTicket(env, { userId = USER_ID, files = [] } = {}) {
  const nonce = await openForm(env, userId);
  await handle(env, submit(env, nonce, { user: { id: userId } }, files));
  const report = await readReport(env, nonce);
  assert.equal(report.status, 'open');
  return report;
}
async function actionModal(env, report, route, changes = {}) {
  const clicked = ticketInteraction(env, report, route, changes);
  await handle(env, clicked);
  const modal = clicked.calls.find(call => call.method === 'modal');
  assert.ok(modal, 'An authorized action must open its native modal.');
  return modal.payload;
}
function actionSubmission(env, report, modal, note, changes = {}) {
  const fields = new ModalSubmitFields([{ type: ComponentType.Label, component: { type: ComponentType.TextInput, customId: 'note', value: note } }]);
  return ticketInteraction(env, report, 'unused', {
    customId: modal.custom_id, isButton: () => false, isModalSubmit: () => true, fields, ...changes,
  });
}
function controlIds(payload) {
  const ids = [];
  function walk(component) {
    if (component.custom_id) ids.push(component.custom_id);
    for (const child of component.components || []) walk(child);
    if (component.accessory) walk(component.accessory);
  }
  for (const component of payload.components || []) walk(component);
  return ids;
}

test('private report close and reopen preserve evidence after the public source channel has been deleted', async t => {
  const env = await prepared(t); const evidence = attachment(env);
  const report = await openTicket(env, { files: [evidence] });
  const channel = env.guild.channels.cache.get(report.channelId);
  const summary = channel.messages.cache.get(report.messageId);
  const downloads = env.downloads.length; const createsBefore = ticketCreates(env).length; const sendsBefore = ticketSends(env).length;
  env.guild.channels.cache.delete(SOURCE_ID);
  await handle(env, ticketInteraction(env, report, 'close'));
  assert.equal((await readReport(env, report.nonce)).status, 'closed');
  assert.equal(channel.permissionsFor({ id: USER_ID }).has(P.SendMessages), false);
  await handle(env, ticketInteraction(env, report, 'reopen'));
  assert.equal((await readReport(env, report.nonce)).status, 'open');
  assert.equal(channel.permissionsFor({ id: USER_ID }).has(P.SendMessages), true);
  assert.equal(summary.attachments.size, 1); assert.equal(env.downloads.length, downloads);
  assert.equal((await run(env)).code, 'SAVED_CHANNEL_UNAVAILABLE');
  assert.equal(ticketCreates(env).length, createsBefore); assert.equal(ticketSends(env).length, sendsBefore);
  // Exact private access remains mandatory even when the public source is gone.
  channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
  const mutationsBefore = env.guild.mutations.length;
  const claim = ticketInteraction(env, report, 'claim', administrator(OTHER_USER_ID));
  await handle(env, claim);
  assert.equal((await readReport(env, report.nonce)).workflow.assigneeId, null);
  assert.ok(JSON.stringify(claim.calls).includes('could not be completed'));
  assert.equal(env.guild.mutations.length, mutationsBefore);
});

test('private report transition recovery runs despite a deleted public panel or source channel', async t => {
  for (const removed of ['panel', 'channel']) {
    const env = await prepared(t); const report = await openTicket(env);
    env.guild.loseChannelEditResponseOnce = true;
    await handle(env, ticketInteraction(env, report, 'close'));
    assert.equal((await readReport(env, report.nonce)).status, 'closing');
    const state = await readState(env);
    if (removed === 'panel') env.guild.source.messages.cache.delete(state.panel.messageId);
    else env.guild.channels.cache.delete(SOURCE_ID);
    const permissionEdits = env.guild.mutations.filter(item => item.method === 'channel.edit').length;
    const sendsBefore = env.guild.mutations.filter(item => item.method === 'send').length;
    const result = await run(env);
    assert.equal(result.code, removed === 'panel' ? 'MESSAGE_UNAVAILABLE' : 'SAVED_CHANNEL_UNAVAILABLE');
    assert.equal((await readReport(env, report.nonce)).status, 'closed');
    assert.equal((await readState(env)).active[USER_ID], undefined);
    assert.equal(env.guild.mutations.filter(item => item.method === 'channel.edit').length, permissionEdits);
    assert.equal(env.guild.mutations.filter(item => item.method === 'send').length, sendsBefore);
  }
});

test('uncertain report and follow-up modal responses never send a second initial ACK', async t => {
  for (const repliedFlag of [false, true]) {
    const env = await prepared(t); const before = env.guild.mutations.length;
    const loseModal = { async showModal(modal) {
      this.calls.push({ method: 'modal', payload: modal.toJSON() }); this.replied = repliedFlag; throw new Error('Lost modal response');
    } };
    const opening = interaction(env, 'pc:bugs:report', loseModal); await handle(env, opening);
    assert.deepEqual(opening.calls.map(call => call.method), ['modal']); assert.equal(env.guild.mutations.length, before);
    const id = (await readState(env)).forms[USER_ID].nonce;
    await handle(env, submit(env, id)); const report = await readReport(env, id); const beforeQuestion = env.guild.mutations.length;
    const question = ticketInteraction(env, report, 'info', { ...administrator(OTHER_USER_ID), ...loseModal });
    await handle(env, question); assert.deepEqual(question.calls.map(call => call.method), ['modal']);
    assert.equal((await readReport(env, id)).workflow.lastNote, null); assert.equal(env.guild.mutations.length, beforeQuestion);
  }
});

test('unconfirmed report submission and close ACKs never save a transition or mutate Discord', async t => {
  for (const deferredFlag of [false, true]) {
    const env = await prepared(t); const id = await openForm(env); let attempts = 0;
    const loseAck = { async deferReply() { attempts++; this.deferred = deferredFlag; throw new Error('Lost defer response'); } };
    const before = env.guild.mutations.length;
    const submission = submit(env, id, loseAck); await handle(env, submission);
    assert.equal(attempts, 1); assert.equal(submission.calls.length, 0); assert.equal(env.guild.mutations.length, before);
    assert.equal((await readState(env)).active[USER_ID], undefined); await assert.rejects(readReport(env, id), { code: 'ENOENT' });
    await handle(env, submit(env, id)); const report = await readReport(env, id); const beforeClose = env.guild.mutations.length;
    const close = ticketInteraction(env, report, 'close', loseAck); await handle(env, close);
    assert.equal(attempts, 2); assert.equal(close.calls.length, 0);
    assert.equal((await readReport(env, id)).status, 'open'); assert.equal(env.guild.mutations.length, beforeClose);
  }
});

test('report validation before an initial modal attempt remains privately answerable', async t => {
  const env = await prepared(t); const report = await openTicket(env); const before = env.guild.mutations.length;
  const question = ticketInteraction(env, report, 'info'); await handle(env, question);
  assert.deepEqual(question.calls.map(call => call.method), ['reply']);
  assert.ok(JSON.stringify(question.calls).includes('administrator actions')); assert.equal(env.guild.mutations.length, before);
});

test('an inconsistent active-user binding never reveals another member’s private report link', async t => {
  const env = await prepared(t); const report = await openTicket(env); const before = env.guild.mutations.length;
  const state = await readState(env); delete state.active[USER_ID]; state.active[OTHER_USER_ID] = report.nonce;
  await fs.writeFile(path.join(env.dataDir, 'bug-reports.json'), JSON.stringify(state));
  for (const action of ['mine', 'report']) {
    const click = interaction(env, 'pc:bugs:' + action, { user: { id: OTHER_USER_ID } });
    await handle(env, click);
    assert.equal(JSON.stringify(click.calls).includes('<#' + report.channelId + '>'), false);
    assert.ok(JSON.stringify(click.calls).includes('could not be verified'));
    assert.equal(click.calls.some(call => call.method === 'modal'), false);
  }
  assert.equal(env.guild.mutations.length, before);
  assert.equal((await readReport(env, report.nonce)).openerId, USER_ID);
  assert.deepEqual((await readState(env)).active, state.active, 'An inconsistent mapping must not be reset or reassigned.');
});

test('provisions only the saved guild/channel and reconciles a lost panel response without another public post', async t => {
  const env = await environment(t);
  const other = makeGuild(OTHER_GUILD_ID);
  env.client = makeClient([other, env.guild]);
  env.guild.losePanelResponseOnce = true;
  assert.equal((await run(env)).status, 'pending');
  assert.equal((await run(env)).status, 'complete');
  assert.equal(env.guild.mutations.filter(item => item.method === 'send').length, 1);
  assert.equal(other.mutations.length, 0);
  assert.equal((await readState(env)).channelId, SOURCE_ID);
});

test('bug workflows reject corrupt root bindings without resetting existing reports or changing Discord', async t => {
  const changes = [
    value => { value.channelIds.support = SOURCE_ID; },
    value => { value.categoryIds.start = SOURCE_ID; },
    value => { value.channelIds.unexpected = '200000000000000099'; },
    value => { value.completedVersion = 'unknown-layout'; },
    value => { value.completedVersion = 'pet-crackers-layout-1'; },
    value => { value.pendingCreate = { kind: 'channel', key: 'rules', parentId: '200000000000000098' }; },
  ];
  for (const change of changes) {
    const env = await prepared(t); const report = await openTicket(env); const before = env.guild.mutations.length;
    const filename = path.join(env.dataDir, 'server-layout.json');
    const layout = JSON.parse(await fs.readFile(filename, 'utf8')); change(layout);
    const bytes = JSON.stringify(layout); await fs.writeFile(filename, bytes);
    assert.equal((await run(env)).code, 'STATE_INVALID');
    await handle(env, ticketInteraction(env, report, 'close'));
    assert.equal(env.guild.mutations.length, before);
    assert.deepEqual(await readReport(env, report.nonce), report);
    assert.equal(await fs.readFile(filename, 'utf8'), bytes);
    assert.equal((await readState(env)).active[USER_ID], report.nonce);
  }
});

test('a report opens a source-bound modal, acknowledges submission early, and creates one genuinely private ticket', async t => {
  const env = await prepared(t);
  const nonce = await openForm(env);
  assert.match(nonce, /^[a-f0-9]{24}$/);
  const formState = await readState(env);
  assert.equal(formState.forms[USER_ID].nonce, nonce);
  assert.equal(formState.forms[USER_ID].sourceMessageId, env.guild.source.messages.cache.first().id);
  const submitted = submit(env, nonce, { values: { expected: '' } });
  env.guild.ioGuard = () => assert.equal(submitted.deferred, true, 'Defer the private modal reply before Discord or download I/O.');
  assert.equal(await handle(env, submitted), true);
  env.guild.ioGuard = null;
  assert.equal(submitted.calls[0].method, 'defer');
  const report = await readReport(env, nonce);
  assert.equal(report.status, 'open');
  assert.equal(report.expected, '');
  env.client = makeClient([env.guild]);
  assert.equal((await run(env)).status, 'complete', 'An empty optional expected-result field must remain valid after restart.');
  assert.equal((await readState(env)).active[USER_ID], nonce);
  const ticket = env.guild.channels.cache.get(report.channelId);
  const category = env.guild.channels.cache.get(ticket.parentId);
  assert.equal(category.type, ChannelType.GuildCategory);
  assert.equal(category.permissionsFor(env.guild.roles.everyone).has(P.ViewChannel), false);
  assert.equal(ticket.permissionsFor(env.guild.roles.everyone).has(P.ViewChannel), false);
  assert.equal(ticket.permissionsFor({ id: USER_ID }).has(P.ViewChannel), true);
  assert.equal(ticket.permissionsFor({ id: OTHER_USER_ID }).has(P.ViewChannel), false);
  assert.deepEqual([...ticket.permissionOverwrites.cache.keys()].sort(), [GUILD_ID, BOT_ID, USER_ID].sort());
  assert.equal(ticketCreates(env).length, 1);
  assert.equal(ticketSends(env).length, 1);
});

test('unrelated source messages, users, guilds, channels, expired forms and replays cannot create a report', async t => {
  const env = await prepared(t);
  const ownMessage = env.guild.source.messages.cache.first();
  for (const change of [
    { guildId: OTHER_GUILD_ID }, { channelId: '200000000000000099' },
    { message: { ...ownMessage, author: { id: OTHER_USER_ID } } },
    { message: { ...ownMessage, id: '400000000000000099' } },
    { message: { ...ownMessage, webhookId: '500000000000000001' } },
  ]) {
    const opening = interaction(env, 'pc:bugs:report', change);
    await handle(env, opening);
    assert.equal(opening.calls.some(call => call.method === 'modal'), false);
  }
  const nonce = await openForm(env);
  for (const change of [
    { user: { id: OTHER_USER_ID } }, { guildId: OTHER_GUILD_ID }, { channelId: '200000000000000099' },
    { message: { ...ownMessage, id: '400000000000000099' } },
  ]) await handle(env, submit(env, nonce, change));
  assert.equal(ticketCreates(env).length, 0);
  env.time += 16 * 60 * 1000;
  await handle(env, submit(env, nonce));
  assert.equal(ticketCreates(env).length, 0);
  const fresh = await openForm(env);
  await handle(env, submit(env, fresh));
  await handle(env, submit(env, fresh));
  assert.equal(ticketCreates(env).length, 1);
  assert.equal(ticketSends(env).length, 1);
});

test('concurrent submissions by one member create one report and My Report returns its private channel', async t => {
  const env = await prepared(t);
  const nonce = await openForm(env);
  await Promise.all([handle(env, submit(env, nonce)), handle(env, submit(env, nonce))]);
  assert.equal(ticketCreates(env).length, 1);
  assert.equal(ticketSends(env).length, 1);
  const report = await readReport(env, nonce);
  const mine = interaction(env, 'pc:bugs:mine');
  await handle(env, mine);
  assert.match(messageText(mine.calls.at(-1).payload), new RegExp(report.channelId));
  const repeat = interaction(env, 'pc:bugs:report');
  await handle(env, repeat);
  assert.equal(repeat.calls.some(call => call.method === 'modal'), false);
  for (const route of ['tips', 'visit_game']) {
    const clicked = interaction(env, 'pc:bugs:' + route);
    await handle(env, clicked);
    assert.ok(clicked.calls.length);
    if (route === 'visit_game') assert.equal(clicked.calls.at(-1).payload.content, 'Game will be available soon.');
  }
});

test('a slow report download does not delay another member’s initial Report acknowledgement', async t => {
  const env = await prepared(t);
  const nonce = await openForm(env);
  const file = attachment(env);
  let release;
  let announceDownload;
  const blocked = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { announceDownload = resolve; });
  env.downloadResponse = async address => {
    announceDownload();
    await blocked;
    const response = new Response(env.fileBytes.get(address));
    Object.defineProperty(response, 'url', { value: address });
    return response;
  };
  const first = handle(env, submit(env, nonce, {}, [file]));
  await started;
  const second = interaction(env, 'pc:bugs:report', { user: { id: OTHER_USER_ID } });
  const handlingSecond = handle(env, second);
  let timeout;
  try {
    const result = await Promise.race([
      second.acknowledged,
      new Promise(resolve => { timeout = setTimeout(() => resolve(false), 1000); }),
    ]);
    assert.equal(result, true, 'An unrelated network job must not hold the initial modal/busy acknowledgement.');
  } finally {
    clearTimeout(timeout);
    release();
    await Promise.all([first, handlingSecond]);
  }
});

test('attachment count, declared size, unsafe URLs and invalid text are rejected before creating a ticket', async t => {
  for (const kind of ['count', 'size', 'host', 'scheme', 'redirect-path', 'credentials', 'text']) {
    const env = await prepared(t);
    const nonce = await openForm(env);
    let files = [attachment(env)];
    if (kind === 'count') files = Array.from({ length: 4 }, (_, index) => attachment(env, String(600000000000000001n + BigInt(index))));
    if (kind === 'size') files[0].size = 8 * 1024 * 1024 + 1;
    if (kind === 'host') files[0].url = 'https://cdn.discordapp.com.evil.example/attachments/1/2/file.png';
    if (kind === 'scheme') files[0].url = 'http://cdn.discordapp.com/attachments/1/2/file.png';
    if (kind === 'redirect-path') files[0].url = 'https://media.discordapp.net/external/remote/file.png';
    if (kind === 'credentials') files[0].url = 'https://user:password@cdn.discordapp.com/attachments/1/2/file.png';
    const submitted = submit(env, nonce, kind === 'text' ? { values: { title: 'x'.repeat(101) } } : {}, files);
    await handle(env, submitted);
    assert.equal(ticketCreates(env).length, 0, kind);
    assert.equal(env.downloads.length, 0, kind);
  }
});

test('uploads verified attachment bytes without authentication to the CDN and never exposes expiring source URLs', async t => {
  for (const encoding of ['identity', 'gzip']) {
    const env = await prepared(t);
    const nonce = await openForm(env);
    const bytes = Buffer.from('independently checked attachment bytes'.repeat(20));
    const file = attachment(env, undefined, bytes);
    file.url = 'https://cdn.discordapp.com/ephemeral-attachments/' + BOT_ID + '/' + file.id + '/screenshot.png';
    env.fileBytes.set(file.url, bytes);
    if (encoding === 'gzip') env.downloadResponse = address => {
      // Node fetch exposes the decoded body but retains the compressed length.
      const response = new Response(bytes, { headers: { 'content-encoding': 'gzip', 'content-length': String(gzipSync(bytes).length) } });
      Object.defineProperty(response, 'url', { value: address });
      return response;
    };
    const submitted = submit(env, nonce, {}, [file]);
    env.guild.ioGuard = () => assert.equal(submitted.deferred, true);
    await handle(env, submitted);
    env.guild.ioGuard = null;
    assert.equal(env.downloads.length, 1);
    const sent = ticketSends(env)[0].payload;
    assert.equal(sent.files.length, 1);
    assert.deepEqual(sent.files[0].attachment, bytes);
    assert.match(sent.files[0].name, /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/);
    assert.equal(JSON.stringify(sent.components).includes(file.url), false);
    assert.ok(JSON.stringify(sent.components).includes('attachment://' + sent.files[0].name));
    const report = await readReport(env, nonce);
    assert.equal(report.status, 'open');
    assert.equal(JSON.stringify(report).includes(file.url), false, 'Remove expiring CDN source URLs after successful delivery.');
  }
});

test('redirected, oversized and truncated download responses cannot create a ticket', async t => {
  for (const kind of ['redirect', 'oversized', 'truncated']) {
    const env = await prepared(t);
    const nonce = await openForm(env);
    const file = attachment(env, undefined, Buffer.from('four'));
    env.downloadResponse = address => {
      const bytes = kind === 'oversized' ? Buffer.alloc(8 * 1024 * 1024 + 1) : Buffer.from(kind === 'truncated' ? 'x' : 'four');
      const response = new Response(bytes);
      Object.defineProperty(response, 'url', { value: address });
      if (kind === 'redirect') Object.defineProperty(response, 'redirected', { value: true });
      return response;
    };
    await handle(env, submit(env, nonce, {}, [file]));
    assert.equal(ticketCreates(env).length, 0, kind);
    assert.equal(ticketSends(env).length, 0, kind);
    if (kind !== 'redirect') {
      assert.equal((await readState(env)).active[USER_ID], undefined, 'A terminal invalid download must not strand the member’s active slot.');
      const fresh = await openForm(env);
      assert.notEqual(fresh, nonce);
    }
  }
});

test('a definitively rejected Discord POST can be retried after permissions are fixed', async t => {
  for (const target of ['rejectCategoryOnce', 'rejectTicketOnce', 'rejectSummaryOnce']) {
    const env = await prepared(t);
    const nonce = await openForm(env);
    env.guild[target] = Object.assign(new Error('Discord rejected this request.'), { status: 403, code: 50013 });
    await handle(env, submit(env, nonce));
    env.client = makeClient([env.guild]);
    await run(env);
    const report = await readReport(env, nonce);
    assert.equal(report.status, 'open', target);
    assert.equal([...env.guild.channels.cache.values()].filter(channel => /^bug-[a-f0-9]{12}$/.test(channel.name)).length, 1, target);
    assert.equal(env.guild.channels.cache.get(report.channelId).messages.cache.size, 1, target);
  }
});

test('an uncertain POST with no visible result is never blindly repeated after restart', async t => {
  for (const target of ['rejectCategoryOnce', 'rejectTicketOnce', 'rejectSummaryOnce']) {
    const env = await prepared(t);
    const nonce = await openForm(env);
    env.guild[target] = Object.assign(new Error('The request timed out; its outcome is unknown.'), { code: 'ETIMEDOUT' });
    await handle(env, submit(env, nonce));
    const mutationCount = env.guild.mutations.length;
    env.client = makeClient([env.guild]);
    await run(env);
    assert.equal(env.guild.mutations.length, mutationCount, target);
    assert.notEqual((await readReport(env, nonce)).status, 'open', target);
  }
});

test('lost private-category, ticket-channel, or summary responses are recovered after restart without duplicates', async t => {
  for (const loss of ['loseCategoryResponseOnce', 'loseChannelResponseOnce', 'loseSummaryResponseOnce']) {
    const env = await prepared(t);
    const nonce = await openForm(env);
    env.guild[loss] = true;
    await handle(env, submit(env, nonce));
    env.client = makeClient([env.guild]);
    await run(env);
    const report = await readReport(env, nonce);
    assert.equal(report.status, 'open', loss);
    assert.equal(ticketCreates(env).length, 1, loss);
    assert.equal(ticketSends(env).length, 1, loss);
    assert.equal([...env.guild.channels.cache.values()].filter(channel => channel.type === ChannelType.GuildCategory).length, 1, loss);
  }
});

test('an existing category with an unrelated viewer is never adopted or widened for private reports', async t => {
  const env = await prepared(t);
  const category = env.guild.addChannel({ name: 'Bug Reports', type: ChannelType.GuildCategory, permissionOverwrites: [
    { id: GUILD_ID, type: 0, deny: [P.ViewChannel] },
    { id: BOT_ID, type: 1, allow: ALL_PERMISSIONS },
    { id: '500000000000000001', type: 0, allow: [P.ViewChannel] },
  ] });
  const nonce = await openForm(env);
  await handle(env, submit(env, nonce));
  assert.equal(ticketCreates(env).length, 0);
  assert.equal(env.guild.mutations.some(item => item.method === 'channel.edit' && item.id === category.id), false);
  assert.equal(category.permissionOverwrites.cache.has('500000000000000001'), true);
});

test('corrupt state, a missing saved channel, and missing permissions cause no Discord mutations', async t => {
  for (const kind of ['state', 'channel', 'permission']) {
    const env = await environment(t);
    if (kind === 'state') await fs.writeFile(path.join(env.dataDir, 'bug-reports.json'), '{broken');
    if (kind === 'channel') env.guild.channels.cache.delete(SOURCE_ID);
    if (kind === 'permission') env.guild.members.me.permissions.remove(P.ManageChannels);
    assert.equal((await run(env)).status, 'pending');
    assert.equal(env.guild.mutations.length, 0, kind);
    if (kind === 'state') assert.equal(await fs.readFile(path.join(env.dataDir, 'bug-reports.json'), 'utf8'), '{broken');
  }
});

test('only the opener or an administrator can close a report, closure keeps a read-only archive and releases the limit', async t => {
  const env = await prepared(t);
  const nonce = await openForm(env);
  const file = attachment(env);
  await handle(env, submit(env, nonce, {}, [file]));
  let report = await readReport(env, nonce);
  assert.equal(JSON.stringify(report).includes(file.url), false);
  const ticket = env.guild.channels.cache.get(report.channelId);
  const summary = ticket.messages.cache.get(report.messageId);
  const uploadedName = summary.attachments.first().name;
  env.downloadResponse = () => { throw new Error('Closure must reuse delivered attachments, not fetch removed source URLs.'); };
  const closing = changes => interaction(env, 'pc:bugs:close:' + nonce, { channelId: ticket.id, channel: ticket, message: summary, ...changes });
  const mutations = env.guild.mutations.length;
  await handle(env, closing({ user: { id: OTHER_USER_ID } }));
  assert.equal(env.guild.mutations.length, mutations);
  assert.equal((await readReport(env, nonce)).status, 'open');
  await handle(env, closing({}));
  report = await readReport(env, nonce);
  assert.equal(report.status, 'closed');
  assert.equal(env.guild.channels.cache.has(ticket.id), true);
  assert.equal(ticket.permissionsFor({ id: USER_ID }).has(P.ViewChannel), true);
  assert.equal(ticket.permissionsFor({ id: USER_ID }).has(P.SendMessages), false);
  assert.equal(ticket.permissionsFor({ id: USER_ID }).has(P.SendMessagesInThreads), false);
  assert.equal(summary.attachments.size, 1);
  assert.ok(JSON.stringify(summary.components).includes('attachment://' + uploadedName));
  assert.equal(env.downloads.length, 1);
  assert.equal((await readState(env)).active[USER_ID], undefined);
  const next = await openForm(env);
  await handle(env, submit(env, next));
  const second = await readReport(env, next);
  const secondChannel = env.guild.channels.cache.get(second.channelId);
  env.client = makeClient([env.guild]);
  await handle(env, interaction(env, 'pc:bugs:close:' + next, {
    channelId: secondChannel.id, channel: secondChannel, message: secondChannel.messages.cache.get(second.messageId),
    user: { id: OTHER_USER_ID }, memberPermissions: new PermissionsBitField([P.Administrator]),
  }));
  assert.equal((await readReport(env, next)).status, 'closed');
});

test('only an administrator can claim a report, concurrent claims pick one assignee, and only that assignee can release it', async t => {
  const env = await prepared(t);
  const report = await openTicket(env, { files: [attachment(env)] });
  const before = await readReport(env, report.nonce);
  await handle(env, ticketInteraction(env, report, 'claim'));
  assert.deepEqual((await readReport(env, report.nonce)).workflow, before.workflow);
  const attempts = [OTHER_USER_ID, SECOND_ADMIN_ID].map(id => ticketInteraction(env, report, 'claim', administrator(id)));
  await Promise.all(attempts.map(clicked => handle(env, clicked)));
  let saved = await readReport(env, report.nonce);
  assert.ok([OTHER_USER_ID, SECOND_ADMIN_ID].includes(saved.workflow.assigneeId));
  assert.equal(saved.workflow.stage, 'in_review');
  assert.equal(saved.workflow.history.filter(event => event.kind === 'claimed').length, 1);
  const assignee = saved.workflow.assigneeId;
  const otherAdmin = assignee === OTHER_USER_ID ? SECOND_ADMIN_ID : OTHER_USER_ID;
  await Promise.all([0, 1].map(() => handle(env, ticketInteraction(env, report, 'claim', administrator(assignee)))));
  saved = await readReport(env, report.nonce);
  assert.equal(saved.workflow.assigneeId, assignee, 'Repeated or stale Claim actions must never release the claim.');
  assert.equal(saved.workflow.history.filter(event => event.kind === 'claimed').length, 1);
  assert.equal(saved.workflow.history.filter(event => event.kind === 'released').length, 0);
  await handle(env, ticketInteraction(env, report, 'release', administrator(otherAdmin)));
  assert.equal((await readReport(env, report.nonce)).workflow.assigneeId, assignee);
  env.client = makeClient([env.guild]);
  await Promise.all([0, 1].map(() => handle(env, ticketInteraction(env, report, 'release', administrator(assignee)))));
  saved = await readReport(env, report.nonce);
  assert.equal(saved.workflow.assigneeId, null);
  assert.equal(saved.workflow.history.filter(event => event.kind === 'released').length, 1);
  const summary = env.guild.channels.cache.get(report.channelId).messages.cache.get(report.messageId);
  assert.equal(summary.attachments.size, 1, 'Workflow edits must retain the original evidence.');
  assert.equal(ticketCreates(env).length, 1);
  assert.equal(ticketSends(env).length, 1, 'Workflow changes update the owned summary in place.');
});

test('older claim and release interactions cannot undo a later assignment after process restart', async t => {
  const env = await prepared(t); const report = await openTicket(env);
  await handle(env, ticketInteraction(env, report, 'claim', administrator(OTHER_USER_ID)));
  const release = ticketInteraction(env, report, 'release', administrator(OTHER_USER_ID)); await handle(env, release);
  const reclaim = ticketInteraction(env, report, 'claim', administrator(OTHER_USER_ID)); await handle(env, reclaim);
  const saved = await readReport(env, report.nonce); const before = env.guild.mutations.length;
  assert.equal(saved.workflow.lastActionId, reclaim.id);
  const modulePath = require.resolve('../bot/bug-reports.cjs'); delete require.cache[modulePath];
  const restarted = require(modulePath).handleBugReportInteraction;
  await restarted(ticketInteraction(env, report, 'release', { ...administrator(OTHER_USER_ID), id: release.id }), options(env));
  const final = await readReport(env, report.nonce);
  assert.equal(final.workflow.assigneeId, OTHER_USER_ID); assert.deepEqual(final.workflow.history, saved.workflow.history);
  assert.equal(final.workflow.lastActionId, reclaim.id); assert.equal(env.guild.mutations.length, before);

  // A newer explicit Release is also an ordering fence when already unassigned.
  await handle(env, ticketInteraction(env, report, 'release', administrator(OTHER_USER_ID)));
  const delayedClaim = ticketInteraction(env, report, 'claim', administrator(OTHER_USER_ID));
  const alreadyReleased = ticketInteraction(env, report, 'release', administrator(OTHER_USER_ID));
  await handle(env, alreadyReleased); await handle(env, delayedClaim);
  assert.equal((await readReport(env, report.nonce)).workflow.assigneeId, null);
  assert.equal((await readReport(env, report.nonce)).workflow.lastActionId, alreadyReleased.id);
});

test('older close and reopen events cannot reverse a later report lifecycle decision', async t => {
  const env = await prepared(t); const report = await openTicket(env);
  const close = ticketInteraction(env, report, 'close'); await handle(env, close);
  const reopen = ticketInteraction(env, report, 'reopen'); await handle(env, reopen);
  await handle(env, ticketInteraction(env, report, 'close', { id: close.id }));
  assert.equal((await readReport(env, report.nonce)).status, 'open');
  const lastClose = ticketInteraction(env, report, 'close'); await handle(env, lastClose);
  const before = env.guild.mutations.length; const saved = await readReport(env, report.nonce);
  await handle(env, ticketInteraction(env, report, 'reopen', { id: reopen.id }));
  const final = await readReport(env, report.nonce);
  assert.equal(final.status, 'closed'); assert.equal(final.workflow.lastActionId, lastClose.id);
  assert.deepEqual(final.workflow.history, saved.workflow.history); assert.equal(env.guild.mutations.length, before);
  assert.equal((await readState(env)).active[USER_ID], undefined);
});

test('report actions preserve admission order while later initial ACKs can finish first', async t => {
  const env = await prepared(t); const report = await openTicket(env);
  let releaseAck; const pendingAck = new Promise(resolve => { releaseAck = resolve; }); let started = false;
  const claim = ticketInteraction(env, report, 'claim', { ...administrator(OTHER_USER_ID), async deferReply(payload) {
    started = true; await pendingAck; this.deferred = true; this.calls.push({ method: 'defer', payload });
  } });
  const claiming = handle(env, claim); assert.equal(started, true);
  const release = ticketInteraction(env, report, 'release', administrator(OTHER_USER_ID));
  const releasing = handle(env, release); let timeout;
  try {
    assert.equal(await Promise.race([release.acknowledged, new Promise(resolve => { timeout = setTimeout(() => resolve(false), 1000); })]), true);
    assert.equal((await readReport(env, report.nonce)).workflow.assigneeId, null, 'No action may mutate before its own initial ACK succeeds.');
  } finally { clearTimeout(timeout); releaseAck(); await Promise.all([claiming, releasing]); }
  const saved = await readReport(env, report.nonce);
  assert.equal(saved.workflow.assigneeId, null); assert.equal(saved.workflow.lastActionId, release.id);
  assert.deepEqual(saved.workflow.history.filter(event => ['claimed', 'released'].includes(event.kind)).map(event => event.kind), ['claimed', 'released']);
});

test('a persisted reopen reservation restores its interaction ordering before an older close can act', async t => {
  const env = await prepared(t); const report = await openTicket(env);
  const close = ticketInteraction(env, report, 'close'); await handle(env, close);
  const reopen = ticketInteraction(env, report, 'reopen');
  const state = await readState(env); state.active[USER_ID] = report.nonce;
  state.pendingReopens = { [USER_ID]: { reportNonce: report.nonce, actorId: USER_ID, eventId: 'd'.repeat(24), interactionId: reopen.id } };
  await fs.writeFile(path.join(env.dataDir, 'bug-reports.json'), JSON.stringify(state));
  await handle(env, ticketInteraction(env, report, 'close', { id: close.id }));
  const saved = await readReport(env, report.nonce);
  assert.equal(saved.status, 'open'); assert.equal(saved.workflow.lastActionId, reopen.id);
  assert.equal(saved.workflow.history.filter(event => event.kind === 'closed').length, 1);
  assert.equal(saved.workflow.history.filter(event => event.kind === 'reopened').length, 1);
  assert.equal((await readState(env)).pendingReopens[USER_ID], undefined);
  assert.equal((await readState(env)).active[USER_ID], report.nonce);
});

test('request-info and member updates use bound one-time modals, show their workflow state, and survive restart', async t => {
  const env = await prepared(t);
  const report = await openTicket(env);
  const unauthorized = ticketInteraction(env, report, 'info');
  await handle(env, unauthorized);
  assert.equal(unauthorized.calls.some(call => call.method === 'modal'), false);
  await handle(env, ticketInteraction(env, report, 'claim', administrator(OTHER_USER_ID)));
  const modal = await actionModal(env, report, 'info', administrator(OTHER_USER_ID));
  const before = (await readReport(env, report.nonce)).workflow.history.length;
  for (const change of [
    administrator(SECOND_ADMIN_ID),
    { ...administrator(OTHER_USER_ID), guildId: OTHER_GUILD_ID },
    { ...administrator(OTHER_USER_ID), channelId: SOURCE_ID },
    { ...administrator(OTHER_USER_ID), message: env.guild.source.messages.cache.first() },
  ]) await handle(env, actionSubmission(env, report, modal, 'What device were you using?', change));
  assert.equal((await readReport(env, report.nonce)).workflow.history.length, before);
  const question = actionSubmission(env, report, modal, 'What device were you using?', administrator(OTHER_USER_ID));
  env.guild.ioGuard = () => assert.equal(question.deferred, true, 'A modal submission must acknowledge privately before Discord I/O.');
  await handle(env, question);
  env.guild.ioGuard = null;
  let saved = await readReport(env, report.nonce);
  assert.equal(saved.workflow.stage, 'waiting_on_member');
  assert.equal(saved.workflow.lastNote.text, 'What device were you using?');
  assert.equal(saved.workflow.history.filter(event => event.kind === 'request_info').length, 1);
  await handle(env, actionSubmission(env, report, modal, 'A replay must not become a second question.', administrator(OTHER_USER_ID)));
  assert.equal((await readReport(env, report.nonce)).workflow.history.filter(event => event.kind === 'request_info').length, 1);
  const answerModal = await actionModal(env, report, 'details');
  await handle(env, actionSubmission(env, report, answerModal, 'Windows 11; it occurs every time.'));
  saved = await readReport(env, report.nonce);
  assert.equal(saved.workflow.stage, 'in_review');
  assert.equal(saved.workflow.lastNote.text, 'Windows 11; it occurs every time.');
  assert.equal(saved.workflow.lastNote.actorId, USER_ID);
  const snapshot = clone(saved.workflow.history);
  env.client = makeClient([env.guild]);
  await run(env);
  assert.deepEqual((await readReport(env, report.nonce)).workflow.history, snapshot);
  const summary = env.guild.channels.cache.get(report.channelId).messages.cache.get(report.messageId);
  assert.match(messageText(summary), /Windows 11/);
  assert.match(messageText(summary), new RegExp(OTHER_USER_ID));
  assert.equal(ticketSends(env).length, 1);
});

test('expired or invalid action notes cannot change report history and a delayed workflow edit does not block a modal acknowledgement', async t => {
  const env = await prepared(t);
  const report = await openTicket(env);
  const modal = await actionModal(env, report, 'details');
  const before = (await readReport(env, report.nonce)).workflow.history.length;
  await handle(env, actionSubmission(env, report, modal, ' '.repeat(3)));
  await handle(env, actionSubmission(env, report, modal, 'x'.repeat(1001)));
  env.time += 16 * 60 * 1000;
  await handle(env, actionSubmission(env, report, modal, 'This action form has expired.'));
  assert.equal((await readReport(env, report.nonce)).workflow.history.length, before);
  let release;
  let announce;
  const blocker = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { announce = resolve; });
  env.guild.beforeMessageEdit = async () => { announce(); await blocker; };
  const claiming = handle(env, ticketInteraction(env, report, 'claim', administrator(OTHER_USER_ID)));
  await started;
  const clicked = ticketInteraction(env, report, 'details');
  const processing = handle(env, clicked);
  let timer;
  try {
    assert.equal(await Promise.race([clicked.acknowledged, new Promise(resolve => { timer = setTimeout(() => resolve(false), 1000); })]), true,
      'A pending network edit must not consume the initial interaction deadline; a private busy reply is acceptable.');
  } finally {
    clearTimeout(timer);
    release();
    env.guild.beforeMessageEdit = null;
    await Promise.all([claiming, processing]);
  }
});

test('the opener can reopen a closed report in the same private channel with its files and workflow history intact', async t => {
  const env = await prepared(t);
  const report = await openTicket(env, { files: [attachment(env)] });
  await handle(env, ticketInteraction(env, report, 'close'));
  const closed = await readReport(env, report.nonce);
  assert.equal(closed.status, 'closed');
  await handle(env, ticketInteraction(env, closed, 'reopen', { user: { id: OTHER_USER_ID } }));
  assert.equal((await readReport(env, report.nonce)).status, 'closed');
  env.client = makeClient([env.guild]);
  const clicked = ticketInteraction(env, closed, 'reopen');
  env.guild.ioGuard = () => assert.equal(clicked.deferred, true);
  await handle(env, clicked);
  env.guild.ioGuard = null;
  const reopened = await readReport(env, report.nonce);
  assert.equal(reopened.status, 'open');
  assert.equal((await readState(env)).active[USER_ID], report.nonce);
  assert.equal(reopened.channelId, report.channelId);
  assert.equal(reopened.messageId, report.messageId);
  const channel = env.guild.channels.cache.get(report.channelId);
  assert.equal(channel.permissionsFor({ id: USER_ID }).has(P.ViewChannel), true);
  assert.equal(channel.permissionsFor({ id: USER_ID }).has(P.SendMessages), true);
  assert.equal(channel.permissionsFor({ id: USER_ID }).has(P.SendMessagesInThreads), false);
  assert.equal(channel.permissionsFor({ id: OTHER_USER_ID }).has(P.ViewChannel), false);
  const summary = channel.messages.cache.get(report.messageId);
  assert.equal(summary.attachments.size, 1);
  for (const route of ['details', 'close', 'claim', 'info']) {
    const control = summary.components.flatMap(component => component.components || []).find(component => component.custom_id === 'pc:bugs:' + route + ':' + report.nonce);
    assert.ok(control);
    assert.equal(Boolean(control.disabled), false, 'A successful reopen must restore actionable ' + route + ' controls.');
  }
  assert.doesNotMatch(messageText(summary), /Reopening Report/);
  assert.equal(env.downloads.length, 1);
  assert.equal(reopened.workflow.history.filter(event => event.kind === 'closed').length, 1);
  assert.equal(reopened.workflow.history.filter(event => event.kind === 'reopened').length, 1);
  assert.equal(ticketCreates(env).length, 1);
  assert.equal(ticketSends(env).length, 1);
});

test('reopening cannot bypass the one-active limit even when racing a new form submission', async t => {
  const env = await prepared(t);
  const old = await openTicket(env);
  await handle(env, ticketInteraction(env, old, 'close'));
  const next = await openForm(env);
  await Promise.all([handle(env, ticketInteraction(env, old, 'reopen')), handle(env, submit(env, next))]);
  const state = await readState(env);
  assert.equal(Object.keys(state.active).length, 1);
  const records = await Promise.all((await fs.readdir(path.join(env.dataDir, 'bug-reports', 'reports')))
    .filter(name => /^[a-f0-9]{24}\.json$/.test(name))
    .map(name => readReport(env, name.slice(0, -5))));
  const active = records.filter(record => ['preparing', 'opening', 'reopening', 'open', 'closing'].includes(record.status));
  assert.equal(active.length, 1);
  assert.equal(active[0].nonce, state.active[USER_ID]);
  if (state.active[USER_ID] !== old.nonce) {
    await handle(env, ticketInteraction(env, old, 'reopen', administrator(OTHER_USER_ID)));
    assert.equal((await readReport(env, old.nonce)).status, 'closed', 'Administrator reopen also respects the opener’s active limit.');
  }
});

test('partially applied reopen intents, permission edits and summary edits recover without duplicating workflow events', async t => {
  for (const failure of ['persistedIntent', 'loseChannelEditResponseOnce', 'loseMessageEditResponseOnce']) {
    const env = await prepared(t);
    const report = await openTicket(env);
    await handle(env, ticketInteraction(env, report, 'close'));
    if (failure === 'persistedIntent') {
      const state = await readState(env);
      state.active[USER_ID] = report.nonce;
      state.pendingReopens = { [USER_ID]: { reportNonce: report.nonce, actorId: USER_ID, eventId: 'c'.repeat(24) } };
      await fs.writeFile(path.join(env.dataDir, 'bug-reports.json'), JSON.stringify(state));
    } else {
      env.guild[failure] = true;
      await handle(env, ticketInteraction(env, report, 'reopen'));
    }
    assert.equal((await readState(env)).active[USER_ID], report.nonce, 'The slot remains reserved through an uncertain reopen.');
    env.client = makeClient([env.guild]);
    await run(env);
    const saved = await readReport(env, report.nonce);
    assert.equal(saved.status, 'open', failure);
    assert.equal(saved.workflow.history.filter(event => event.kind === 'reopened').length, 1, failure);
    const summary = env.guild.channels.cache.get(saved.channelId).messages.cache.get(saved.messageId);
    assert.doesNotMatch(messageText(summary), /Reopening Report/, failure);
    assert.equal(Boolean(summary.components.flatMap(component => component.components || [])
      .find(component => component.custom_id === 'pc:bugs:details:' + saved.nonce)?.disabled), false, failure);
    assert.equal(ticketCreates(env).length, 1);
    assert.equal(ticketSends(env).length, 1);
  }
});

test('closing immediately after a committed reopen clears any leftover reopen intent atomically with the active slot', async t => {
  const env = await prepared(t);
  const report = await openTicket(env);
  await handle(env, ticketInteraction(env, report, 'close'));
  await handle(env, ticketInteraction(env, report, 'reopen'));
  const reopened = await readReport(env, report.nonce);
  const event = reopened.workflow.history.find(item => item.kind === 'reopened');
  assert.ok(event);
  const state = await readState(env);
  state.pendingReopens = { [USER_ID]: { reportNonce: report.nonce, actorId: USER_ID, eventId: event.id } };
  await fs.writeFile(path.join(env.dataDir, 'bug-reports.json'), JSON.stringify(state));
  await handle(env, ticketInteraction(env, report, 'close'));
  const final = await readReport(env, report.nonce);
  const settled = await readState(env);
  assert.equal(final.status, 'closed');
  assert.equal(final.workflow.history.filter(item => item.kind === 'reopened').length, 1);
  assert.equal(settled.active[USER_ID], undefined);
  assert.equal(settled.pendingReopens?.[USER_ID], undefined);
  env.client = makeClient([env.guild]);
  assert.equal((await run(env)).status, 'complete');
});

test('legacy open and closed records receive the new controls in place, preserving their original form, files and bindings', async t => {
  const env = await prepared(t);
  const open = await openTicket(env, { files: [attachment(env)] });
  const closed = await openTicket(env, { userId: OTHER_USER_ID });
  await handle(env, ticketInteraction(env, closed, 'close', { user: { id: OTHER_USER_ID } }));
  const originals = [];
  for (const initial of [open, closed]) {
    const saved = await readReport(env, initial.nonce);
    delete saved.workflow;
    originals.push(clone(saved));
    await fs.writeFile(path.join(env.dataDir, 'bug-reports', 'reports', saved.nonce + '.json'), JSON.stringify(saved));
    const message = env.guild.channels.cache.get(saved.channelId).messages.cache.get(saved.messageId);
    message.components = [
      { type: ComponentType.TextDisplay, content: 'Legacy bug report' },
      { type: ComponentType.ActionRow, components: [{ type: ComponentType.Button, style: 4, custom_id: 'pc:bugs:close:' + saved.nonce, label: 'Close Report', disabled: saved.status === 'closed' }] },
    ];
  }
  const creates = ticketCreates(env).length;
  const sends = ticketSends(env).length;
  env.client = makeClient([env.guild]);
  for (let pass = 0; pass < 3; pass++) await run(env);
  for (const before of originals) {
    const saved = await readReport(env, before.nonce);
    for (const field of ['title', 'happened', 'steps', 'expected', 'files', 'guildId', 'sourceChannelId', 'channelId', 'messageId', 'createdAt', 'status']) {
      assert.deepEqual(saved[field], before[field], field);
    }
    assert.equal(saved.workflow.schema, 1);
    const summary = env.guild.channels.cache.get(saved.channelId).messages.cache.get(saved.messageId);
    const ids = controlIds(summary);
    assert.equal(ids.length, 6);
    assert.ok(ids.includes('pc:bugs:download:' + saved.nonce));
    assert.ok(ids.includes('pc:bugs:reopen:' + saved.nonce));
  }
  assert.equal(ticketCreates(env).length, creates);
  assert.equal(ticketSends(env).length, sends);
  assert.equal(env.guild.channels.cache.get(open.channelId).messages.cache.get(open.messageId).attachments.size, 1);
});

test('report export is private, source-bound, contains persisted updates, and refuses changed ticket privacy', async t => {
  const env = await prepared(t);
  const report = await openTicket(env);
  const modal = await actionModal(env, report, 'details');
  await handle(env, actionSubmission(env, report, modal, 'This recorded update must appear in the export.'));
  for (const change of [
    { user: { id: OTHER_USER_ID } }, { guildId: OTHER_GUILD_ID }, { channelId: SOURCE_ID },
    { message: env.guild.source.messages.cache.first() },
  ]) {
    const refused = ticketInteraction(env, report, 'download', change);
    await handle(env, refused);
    assert.equal(refused.calls.some(call => call.payload.files?.length), false);
  }
  const download = ticketInteraction(env, report, 'download');
  env.guild.ioGuard = () => assert.equal(download.deferred, true);
  await handle(env, download);
  env.guild.ioGuard = null;
  const downloadPayload = download.calls.find(call => call.payload.files?.length)?.payload;
  const file = downloadPayload?.files[0];
  assert.ok(file && Buffer.isBuffer(file.attachment));
  assert.match(file.name, /\.html$/);
  if (Number(downloadPayload.flags) & MessageFlags.IsComponentsV2) {
    assert.ok(JSON.stringify(downloadPayload.components).includes('attachment://' + file.name), 'A V2 response must expose its uploaded export through a File component.');
  }
  assert.match(file.attachment.toString('utf8'), /This recorded update must appear in the export/);
  assert.match(file.attachment.toString('utf8'), /ordinary|typed directly|channel chat/i);
  const channel = env.guild.channels.cache.get(report.channelId);
  channel.permissionOverwrites.cache.set(SECOND_ADMIN_ID, { id: SECOND_ADMIN_ID, type: OverwriteType.Member,
    allow: new PermissionsBitField(P.ViewChannel), deny: new PermissionsBitField() });
  const exposed = ticketInteraction(env, report, 'download', administrator(OTHER_USER_ID));
  await handle(env, exposed);
  assert.equal(exposed.calls.some(call => call.payload.files?.length), false, 'Do not export a report through a channel whose saved privacy no longer matches.');
});

test('report exports recheck privacy after the last summary read for both opener and administrator', async t => {
  for (const asStaff of [false, true]) {
    const env = await prepared(t); const report = await openTicket(env);
    const channel = env.guild.channels.cache.get(report.channelId);
    const fetch = channel.messages.fetch.bind(channel.messages); let reads = 0;
    channel.messages.fetch = async query => {
      const message = await fetch(query);
      if (query?.message === report.messageId && ++reads === (asStaff ? 2 : 1)) {
        channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
      }
      return message;
    };
    const event = ticketInteraction(env, report, 'download', asStaff ? administrator(OTHER_USER_ID) : {});
    await handle(env, event);
    assert.equal(event.calls.some(call => call.payload.files?.length), false,
      'No export may be released after the final message read exposed its source.');
    assert.deepEqual(await readReport(env, report.nonce), report);
  }
});

test('a saved bug note is not rendered into a channel exposed during its summary read and recovers after repair', async t => {
  const env = await prepared(t); const report = await openTicket(env);
  const modal = await actionModal(env, report, 'details'); const note = 'Private saved note after a final source read.';
  const channel = env.guild.channels.cache.get(report.channelId); const fetch = channel.messages.fetch.bind(channel.messages);
  channel.messages.fetch = async query => {
    const message = await fetch(query);
    if ((await readReport(env, report.nonce)).workflow.history.some(entry => entry.text === note)) {
      channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
    }
    return message;
  };
  const before = env.guild.mutations.length;
  await handle(env, actionSubmission(env, report, modal, note));
  assert.equal(env.guild.mutations.slice(before).some(item => item.method === 'message.edit'), false);
  assert.equal((await readReport(env, report.nonce)).workflow.history.filter(entry => entry.text === note).length, 1);
  channel.messages.fetch = fetch; channel.permissionOverwrites.cache.get(GUILD_ID).deny.add(P.ViewChannel);
  env.client = makeClient([env.guild]); assert.equal((await run(env)).status, 'complete');
  assert.match(messageText(channel.messages.cache.get(report.messageId)), /Private saved note/);
  assert.equal((await readReport(env, report.nonce)).workflow.history.filter(entry => entry.text === note).length, 1);
});

test('a late privacy failure before the first bug summary preserves files and resumes one delivery after repair', async t => {
  const env = await prepared(t); const id = await openForm(env); const file = attachment(env);
  const filename = path.join(env.dataDir, 'bug-reports', 'reports', id + '.json');
  const originalRename = fs.rename; let exposed = false; let channel;
  t.mock.method(fs, 'rename', async (from, to) => {
    const result = await originalRename(from, to);
    if (!exposed && to === filename) {
      const saved = await readReport(env, id);
      if (saved.messageAttempted && !saved.messageId) {
        channel = env.guild.channels.cache.get(saved.channelId);
        channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel); exposed = true;
      }
    }
    return result;
  });
  await handle(env, submit(env, id, {}, [file]));
  assert.equal(exposed, true); assert.equal(ticketSends(env).length, 0);
  assert.equal((await readReport(env, id)).messageAttempted, false);
  assert.equal((await readState(env)).active[USER_ID], id);
  assert.equal((await readReport(env, id)).files.length, 1);
  channel.permissionOverwrites.cache.get(GUILD_ID).deny.add(P.ViewChannel);
  env.client = makeClient([env.guild]); assert.equal((await run(env)).status, 'complete');
  assert.equal(ticketSends(env).length, 1); assert.equal(ticketCreates(env).length, 1);
  assert.equal(env.downloads.length, 1);
  assert.equal(channel.messages.cache.first().attachments.size, 1);
});

test('a manually deleted summary is never recreated merely to add workflow controls', async t => {
  const env = await prepared(t);
  const report = await openTicket(env);
  delete report.workflow;
  await fs.writeFile(path.join(env.dataDir, 'bug-reports', 'reports', report.nonce + '.json'), JSON.stringify(report));
  env.guild.channels.cache.get(report.channelId).messages.cache.delete(report.messageId);
  const sends = ticketSends(env).length;
  env.client = makeClient([env.guild]);
  await run(env);
  assert.equal(ticketSends(env).length, sends);
  assert.equal(env.guild.channels.cache.get(report.channelId).messages.cache.size, 0);
  assert.equal((await readState(env)).active[USER_ID], report.nonce);
});

test('a report at the workflow-history boundary can still close and does not reopen into an unclosable state', async t => {
  const env = await prepared(t);
  const report = await openTicket(env);
  report.workflow.history = Array.from({ length: 499 }, (_, index) => ({
    id: index.toString(16).padStart(24, '0'), kind: 'add_details', actorId: USER_ID,
    at: new Date(env.time).toISOString(), text: 'Recorded update ' + index,
  }));
  report.workflow.lastNote = report.workflow.history.at(-1);
  report.workflow.revision = 499;
  report.workflow.renderedRevision = null;
  await fs.writeFile(path.join(env.dataDir, 'bug-reports', 'reports', report.nonce + '.json'), JSON.stringify(report));
  await handle(env, ticketInteraction(env, report, 'close'));
  let saved = await readReport(env, report.nonce);
  assert.equal(saved.status, 'closed');
  assert.equal(saved.workflow.history.length, 500);
  assert.equal(saved.workflow.history.at(-1).kind, 'closed');
  assert.equal((await readState(env)).active[USER_ID], undefined);
  await handle(env, ticketInteraction(env, report, 'reopen'));
  saved = await readReport(env, report.nonce);
  assert.equal(saved.status, 'closed');
  assert.equal(saved.workflow.history.length, 500);
  assert.equal((await readState(env)).active[USER_ID], undefined);
  assert.equal(env.guild.channels.cache.get(report.channelId).permissionsFor({ id: USER_ID }).has(P.SendMessages), false);
});

test('new staff report actions recheck administrator rights after source reads before any durable mutation', async t => {
  for (const route of ['claim', 'release', 'close', 'reopen', 'close_again', 'reopen_again', 'info', 'details']) {
    const env = await prepared(t);
    const report = await openTicket(env);
    const admin = administrator(OTHER_USER_ID);
    if (route === 'release') await handle(env, ticketInteraction(env, report, 'claim', admin));
    if (['reopen', 'close_again'].includes(route)) await handle(env, ticketInteraction(env, report, 'close'));
    let event;
    if (['info', 'details'].includes(route)) {
      const modal = await actionModal(env, report, route, admin);
      event = actionSubmission(env, report, modal, 'This staff note must not be published after revocation.', admin);
    } else event = ticketInteraction(env, report, route.replace('_again', ''), admin);
    const before = await readReport(env, report.nonce);
    const beforeState = await readState(env);
    const mutations = env.guild.mutations.length;
    const channel = env.guild.channels.cache.get(report.channelId);
    const fetch = channel.messages.fetch;
    let sourceRead = false;
    channel.messages.fetch = async options => {
      const message = await fetch(options);
      sourceRead = true; env.guild.administrators.delete(OTHER_USER_ID);
      return message;
    };
    env.guild.ioGuard = () => assert.equal(event.deferred, true);
    await handle(env, event);
    assert.equal(sourceRead, true); assert.equal(event.memberPermissions.has(P.Administrator), true);
    assert.match(event.calls.map(call => messageText(call.payload)).join('\n'), /no longer have current server administrator access/);
    assert.deepEqual(await readReport(env, report.nonce), before);
    assert.deepEqual(await readState(env), beforeState);
    assert.equal(env.guild.mutations.length, mutations);
  }
});

test('report actions and exports reject administrator revocation during the final private summary read', async t => {
  for (const route of ['claim', 'release', 'close', 'reopen', 'close_again', 'reopen_again', 'info', 'details', 'download']) {
    const env = await prepared(t); const report = await openTicket(env); const admin = administrator(OTHER_USER_ID);
    if (route === 'release') await handle(env, ticketInteraction(env, report, 'claim', admin));
    if (['reopen', 'close_again'].includes(route)) await handle(env, ticketInteraction(env, report, 'close'));
    const modal = ['info', 'details'].includes(route) ? await actionModal(env, report, route, admin) : null;
    const before = await readReport(env, report.nonce); const beforeState = await readState(env); const mutations = env.guild.mutations.length;
    const fetchMember = env.guild.members.fetch; let freshMember;
    env.guild.members.fetch = async (...args) => { freshMember = await fetchMember(...args); return freshMember; };
    const channel = env.guild.channels.cache.get(report.channelId); const fetch = channel.messages.fetch; let reads = 0;
    channel.messages.fetch = async (...args) => {
      const result = await fetch(...args);
      if (++reads === 2) { env.guild.administrators.delete(OTHER_USER_ID); freshMember.permissions.remove(P.Administrator); }
      return result;
    };
    const event = modal ? actionSubmission(env, report, modal, 'This revoked staff action must not be accepted.', admin)
      : ticketInteraction(env, report, route.replace('_again', ''), admin);
    await handle(env, event);
    assert.ok(reads >= 2, route); assert.deepEqual(await readReport(env, report.nonce), before, route);
    assert.deepEqual(await readState(env), beforeState, route); assert.equal(env.guild.mutations.length, mutations, route);
    assert.equal(event.calls.some(call => call.payload.files?.length), false, route);
    assert.match(event.calls.map(call => messageText(call.payload)).join('\n'), /administrator access/, route);
  }
});

test('a report note rejects known authority or privacy changes during its final saved-form read without consuming the form', async t => {
  for (const change of ['authority', 'privacy']) {
    const env = await prepared(t); const report = await openTicket(env); const admin = administrator(OTHER_USER_ID);
    const modal = await actionModal(env, report, 'info', admin); const before = await readReport(env, report.nonce);
    const fetchMember = env.guild.members.fetch; let freshMember;
    env.guild.members.fetch = async (...args) => { freshMember = await fetchMember(...args); return freshMember; };
    const filename = path.join(env.dataDir, 'bug-reports', 'actions', OTHER_USER_ID + '.json');
    const readFile = fs.readFile; let reads = 0;
    const stub = t.mock.method(fs, 'readFile', async (file, ...args) => {
      const bytes = await readFile(file, ...args);
      if (file === filename && ++reads === 2) {
        if (change === 'authority') { env.guild.administrators.delete(OTHER_USER_ID); freshMember.permissions.remove(P.Administrator); }
        else env.guild.channels.cache.get(report.channelId).permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
      }
      return bytes;
    });
    const event = actionSubmission(env, report, modal, 'This question must not be accepted after the late change.', admin);
    await handle(env, event); stub.mock.restore();
    assert.ok(reads >= 2, change); assert.deepEqual(await readReport(env, report.nonce), before, change);
    assert.equal(JSON.parse(await fs.readFile(filename, 'utf8')).consumed, false, change);
  }
});

test('report export revalidates the captured category and a replaced channel after the final channel lookup', async t => {
  for (const asStaff of [false, true]) for (const change of ['category', 'replacement']) {
    const env = await prepared(t); const report = await openTicket(env); const state = await readState(env);
    const channel = env.guild.channels.cache.get(report.channelId); const fetch = env.guild.channels.fetch; let reads = 0;
    env.guild.channels.fetch = async (...args) => {
      const value = await fetch(...args);
      if (args[0] === report.channelId && ++reads === (asStaff ? 3 : 2)) {
        if (change === 'category') env.guild.channels.cache.get(state.categoryId).permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
        else env.guild.channels.cache.set(report.channelId, { ...channel, topic: 'A later changed source.' });
      }
      return value;
    };
    const event = ticketInteraction(env, report, 'download', asStaff ? administrator(OTHER_USER_ID) : {}); await handle(env, event);
    assert.ok(reads >= (asStaff ? 3 : 2), change);
    assert.equal(event.calls.some(call => call.payload.files?.length), false, change);
    assert.match(event.calls.map(call => messageText(call.payload)).join('\n'), /could not be completed/, change);
  }
});

test('report export rejects a category removed from the SDK cache after its final category read', async t => {
  const env = await prepared(t); const report = await openTicket(env); const state = await readState(env);
  const fetch = env.guild.channels.fetch; let reads = 0;
  env.guild.channels.fetch = async (...args) => {
    const value = await fetch(...args);
    if (args[0] === report.channelId && ++reads === 2) env.guild.channels.cache.delete(state.categoryId);
    return value;
  };
  const event = ticketInteraction(env, report, 'download'); await handle(env, event);
  assert.equal(reads, 2); assert.equal(event.calls.some(call => call.payload.files?.length), false);
});

test('administrator revocation while a report action waits in its queue prevents a new staff claim', async t => {
  const env = await prepared(t);
  const report = await openTicket(env);
  const modal = await actionModal(env, report, 'details');
  let release; let reached;
  const gate = new Promise(resolve => { release = resolve; });
  const editing = new Promise(resolve => { reached = resolve; });
  env.guild.beforeMessageEdit = async () => { reached(); await gate; };
  const opener = actionSubmission(env, report, modal, 'The opener can still update their own report.');
  const updating = handle(env, opener);
  await editing;
  const claim = ticketInteraction(env, report, 'claim', administrator(OTHER_USER_ID));
  const claiming = handle(env, claim);
  assert.equal(claim.calls[0].method, 'defer');
  env.guild.administrators.delete(OTHER_USER_ID);
  release(); await Promise.all([updating, claiming]);
  const saved = await readReport(env, report.nonce);
  assert.equal(saved.workflow.assigneeId, null);
  assert.equal(saved.workflow.history.filter(event => event.kind === 'claimed').length, 0);
  assert.equal(saved.workflow.history.filter(event => event.kind === 'add_details').length, 1);
  assert.match(claim.calls.map(call => messageText(call.payload)).join('\n'), /no longer have current server administrator access/);
  assert.deepEqual(env.guild.authorityReads, ['guild', 'roles', 'member']);
});

test('staff exports fail closed after revocation, unknown-member or uncertain reads, and privacy changes during authority refresh', async t => {
  for (const failure of ['revoked', 'unknown-member', 'uncertain', 'changed-privacy']) {
    const env = await prepared(t);
    const report = await openTicket(env);
    const before = await readReport(env, report.nonce);
    const channel = env.guild.channels.cache.get(report.channelId);
    const event = ticketInteraction(env, report, 'download', administrator(OTHER_USER_ID));
    if (failure === 'revoked') {
      const fetch = channel.messages.fetch;
      channel.messages.fetch = async options => {
        const message = await fetch(options); env.guild.administrators.delete(OTHER_USER_ID); return message;
      };
    } else if (failure === 'unknown-member') env.guild.unknownMembers = new Set([OTHER_USER_ID]);
    else if (failure === 'uncertain') env.guild.authorityError = Object.assign(new Error('PRIVATE_AUTHORITY_RESPONSE'), { code: 'ECONNRESET' });
    else {
      const fetchMember = env.guild.members.fetch;
      env.guild.members.fetch = async options => {
        const member = await fetchMember(options);
        channel.permissionOverwrites.cache.set(SECOND_ADMIN_ID, { id: SECOND_ADMIN_ID, type: OverwriteType.Member,
          allow: new PermissionsBitField(P.ViewChannel), deny: new PermissionsBitField() });
        return member;
      };
    }
    const mutations = env.guild.mutations.length;
    env.guild.ioGuard = () => assert.equal(event.deferred, true);
    await handle(env, event);
    assert.equal(event.calls[0].method, 'defer');
    assert.equal(event.calls.some(call => call.payload.files?.length), false);
    const text = event.calls.map(call => messageText(call.payload)).join('\n');
    assert.equal(text.includes(report.title), false); assert.equal(text.includes('PRIVATE_AUTHORITY_RESPONSE'), false);
    assert.deepEqual(await readReport(env, report.nonce), before);
    assert.equal(env.guild.mutations.length, mutations);
  }
});

test('unknown members and uncertain current authority cannot claim reports or commit staff notes', async t => {
  for (const action of ['claim', 'info']) for (const failure of ['unknown-member', 'uncertain']) {
    const env = await prepared(t);
    const report = await openTicket(env);
    const admin = administrator(OTHER_USER_ID);
    const event = action === 'claim' ? ticketInteraction(env, report, action, admin)
      : actionSubmission(env, report, await actionModal(env, report, 'info', admin), 'A denied information request.', admin);
    const before = await readReport(env, report.nonce);
    if (failure === 'unknown-member') env.guild.unknownMembers = new Set([OTHER_USER_ID]);
    else env.guild.authorityError = new Error('Uncertain current role data');
    const mutations = env.guild.mutations.length;
    await handle(env, event);
    assert.deepEqual(await readReport(env, report.nonce), before);
    assert.equal(env.guild.mutations.length, mutations);
    const text = event.calls.map(call => messageText(call.payload)).join('\n');
    assert.match(text, failure === 'unknown-member' ? /no longer have current server administrator access/ : /could not be verified/);
  }
});

test('the opener can update, export, close and reopen their own report without administrator lookups', async t => {
  const env = await prepared(t);
  const report = await openTicket(env);
  env.guild.authorityError = new Error('Opener rights must not depend on administrator role lookups.');
  const modal = await actionModal(env, report, 'details');
  await handle(env, actionSubmission(env, report, modal, 'My own report update.'));
  const downloaded = ticketInteraction(env, report, 'download'); await handle(env, downloaded);
  assert.ok(downloaded.calls.some(call => call.payload.files?.length));
  await handle(env, ticketInteraction(env, report, 'close'));
  assert.equal((await readReport(env, report.nonce)).status, 'closed');
  await handle(env, ticketInteraction(env, report, 'reopen'));
  assert.equal((await readReport(env, report.nonce)).status, 'open');
  assert.deepEqual(env.guild.authorityReads, []);
});

test('already durable staff close and reopen transitions recover after reviewer authority is lost', async t => {
  for (const action of ['close', 'reopen']) {
    const env = await prepared(t);
    const report = await openTicket(env);
    if (action === 'reopen') await handle(env, ticketInteraction(env, report, 'close'));
    env.guild.rejectChannelEditOnce = Object.assign(new Error('Temporary permission write failure'), { status: 503 });
    await handle(env, ticketInteraction(env, report, action, administrator(OTHER_USER_ID)));
    const pending = await readReport(env, report.nonce);
    assert.equal(pending.status, action === 'close' ? 'closing' : 'reopening');
    const reads = env.guild.authorityReads.length;
    env.guild.administrators.delete(OTHER_USER_ID);
    env.guild.authorityError = new Error('A previously committed transition must not be authorized as a new decision.');
    assert.equal((await run(env)).status, 'complete');
    const saved = await readReport(env, report.nonce);
    assert.equal(saved.status, action === 'close' ? 'closed' : 'open');
    const events = saved.workflow.history.filter(event => event.kind === (action === 'close' ? 'closed' : 'reopened') && event.actorId === OTHER_USER_ID);
    assert.equal(events.length, 1);
    assert.equal(env.guild.authorityReads.length, reads);
  }
});

test('My Report returns the verified most recent closed archive across restart and gives priority to a new active report', async t => {
  const env = await prepared(t); const first = await openTicket(env);
  await handle(env, ticketInteraction(env, first, 'close'));
  let state = await readState(env);
  assert.equal(state.active[USER_ID], undefined);
  assert.equal(state.latest[USER_ID].nonce, first.nonce);
  env.client = makeClient([env.guild]);
  env.guild.members.me.permissions.remove(P.ManageRoles);
  const before = env.guild.mutations.length;
  const originalRecord = await fs.readFile(path.join(env.dataDir, 'bug-reports', 'reports', first.nonce + '.json'), 'utf8');
  let writes = 0;
  const write = t.mock.method(fs, 'writeFile', async () => { writes++; throw new Error('Discovery must not write.'); });
  const closed = interaction(env, 'pc:bugs:mine'); env.guild.ioGuard = () => assert.equal(closed.deferred, true);
  await handle(env, closed);
  const text = closed.calls.map(call => messageText(call.payload)).join('\n');
  assert.match(text, /most recent bug report is closed/);
  assert.match(text, /Reopen Report/);
  assert.match(text, new RegExp(first.channelId));
  assert.equal(writes, 0); assert.equal(env.guild.mutations.length, before);
  assert.equal(await fs.readFile(path.join(env.dataDir, 'bug-reports', 'reports', first.nonce + '.json'), 'utf8'), originalRecord);
  write.mock.restore(); env.guild.ioGuard = null; env.guild.members.me.permissions.add(P.ManageRoles);
  const second = await openTicket(env);
  const active = interaction(env, 'pc:bugs:mine'); await handle(env, active);
  const activeText = active.calls.map(call => messageText(call.payload)).join('\n');
  assert.match(activeText, new RegExp(second.channelId));
  assert.doesNotMatch(activeText, new RegExp(first.channelId));
});

test('My Report withholds deleted or changed private destinations and summary ownership without mutating saved evidence', async t => {
  for (const change of ['channel', 'category', 'summary', 'privacy', 'topic', 'message-owner', 'message-id', 'network']) {
    const env = await prepared(t); const record = await openTicket(env); const state = await readState(env);
    const channel = env.guild.channels.cache.get(record.channelId);
    const filename = path.join(env.dataDir, 'bug-reports', 'reports', record.nonce + '.json');
    const originalRecord = await fs.readFile(filename, 'utf8');
    const originalIndex = await fs.readFile(path.join(env.dataDir, 'bug-reports.json'), 'utf8');
    if (change === 'channel') env.guild.channels.cache.delete(channel.id);
    if (change === 'category') env.guild.channels.cache.delete(state.categoryId);
    if (change === 'summary') channel.messages.cache.clear();
    if (change === 'privacy') channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
    if (change === 'topic') channel.topic = 'A different private issue';
    if (change === 'message-owner') channel.messages.cache.get(record.messageId).author.id = OTHER_USER_ID;
    if (change === 'message-id') {
      const message = channel.messages.cache.get(record.messageId);
      channel.messages.fetch = async () => ({ ...message, id: '400000000000000999' });
    }
    if (change === 'network') env.guild.channelFetchError = new Error('Private connection details');
    const before = env.guild.mutations.length;
    const click = interaction(env, 'pc:bugs:mine'); env.guild.ioGuard = () => assert.equal(click.deferred, true);
    await handle(env, click);
    const text = click.calls.map(call => messageText(call.payload)).join('\n');
    assert.doesNotMatch(text, new RegExp(record.channelId), change);
    assert.doesNotMatch(text, /Your private bug report is here|Private connection details/, change);
    assert.match(text, /no longer available|changed and could not be verified|could not be checked/, change);
    assert.equal(env.guild.mutations.length, before, change);
    assert.equal(await fs.readFile(filename, 'utf8'), originalRecord);
    assert.equal(await fs.readFile(path.join(env.dataDir, 'bug-reports.json'), 'utf8'), originalIndex);
  }
});

test('an already-active Report a Bug lookup defers first, rechecks privacy after reading the summary and stops after an uncertain ACK', async t => {
  const env = await prepared(t); const report = await openTicket(env); const channel = env.guild.channels.cache.get(report.channelId);
  const fetch = channel.messages.fetch;
  channel.messages.fetch = async query => {
    const message = await fetch(query);
    channel.permissionOverwrites.cache.get(GUILD_ID).deny.remove(P.ViewChannel);
    return message;
  };
  const click = interaction(env, 'pc:bugs:report'); env.guild.ioGuard = () => assert.equal(click.deferred, true);
  await handle(env, click);
  assert.deepEqual(click.calls.map(call => call.method), ['defer', 'edit']);
  const text = click.calls.map(call => messageText(call.payload)).join('\n');
  assert.match(text, /changed and could not be verified/);
  assert.doesNotMatch(text, new RegExp(report.channelId));
  let reads = 0; env.guild.ioGuard = () => { reads++; };
  const uncertain = interaction(env, 'pc:bugs:report', { async deferReply(payload) {
    this.calls.push({ method: 'defer-attempt', payload }); throw new Error('Lost response');
  } });
  await handle(env, uncertain);
  assert.deepEqual(uncertain.calls.map(call => call.method), ['defer-attempt']);
  assert.equal(reads, 0);
});

test('recent-report migration preserves the newest confirmed action despite equal or corrected creation times', async t => {
  const env = await prepared(t); const first = await openTicket(env);
  await handle(env, ticketInteraction(env, first, 'close'));
  const second = await openTicket(env);
  await handle(env, ticketInteraction(env, second, 'close'));
  await handle(env, ticketInteraction(env, first, 'reopen'));
  await handle(env, ticketInteraction(env, first, 'close'));
  const reopened = await readReport(env, first.nonce);
  let state = await readState(env);
  assert.equal(state.latest[USER_ID].nonce, first.nonce);
  assert.equal(state.latest[USER_ID].order, reopened.workflow.lastActionId);
  delete state.latest; state.reportScanAfter = null;
  await fs.writeFile(path.join(env.dataDir, 'bug-reports.json'), JSON.stringify(state));
  const older = await readReport(env, second.nonce);
  older.createdAt = new Date(env.time + 3600000).toISOString();
  await fs.writeFile(path.join(env.dataDir, 'bug-reports', 'reports', second.nonce + '.json'), JSON.stringify(older));
  const before = env.guild.mutations.length;
  assert.equal((await run(env)).status, 'complete');
  state = await readState(env);
  assert.equal(state.latest[USER_ID].nonce, first.nonce, 'Discord action order is independent of a corrected wall clock or random filename order.');
  assert.equal(env.guild.mutations.length, before);
  const click = interaction(env, 'pc:bugs:mine'); await handle(env, click);
  assert.match(click.calls.map(call => messageText(call.payload)).join('\n'), new RegExp(first.channelId));
});

test('the recent-report index enforces metadata and byte limits without deleting archives or blocking another report', async t => {
  const env = await prepared(t); const existing = await openTicket(env);
  const filename = path.join(env.dataDir, 'bug-reports.json');
  const state = await readState(env);
  const oldestUser = '500000000000000000';
  for (let index = 0; index < 9999; index++) {
    state.latest[String(500000000000000000n + BigInt(index))] = {
      nonce: index.toString(16).padStart(24, '0'), order: String(100000000000000000n + BigInt(index)),
    };
  }
  const encoded = JSON.stringify(state);
  assert.ok(Buffer.byteLength(encoded) < 1024 * 1024);
  await fs.writeFile(filename, encoded);
  const original = await fs.readFile(path.join(env.dataDir, 'bug-reports', 'reports', existing.nonce + '.json'), 'utf8');
  const other = await openTicket(env, { userId: OTHER_USER_ID });
  const updated = await readState(env);
  assert.ok(Object.keys(updated.latest).length <= 10000);
  assert.ok(Buffer.byteLength(await fs.readFile(filename, 'utf8')) <= 1024 * 1024);
  assert.equal(updated.latest[oldestUser], undefined);
  assert.equal(updated.latest[USER_ID].nonce, existing.nonce, 'Active users are kept before optional inactive pointers.');
  assert.equal(updated.active[OTHER_USER_ID], other.nonce);
  assert.equal(await fs.readFile(path.join(env.dataDir, 'bug-reports', 'reports', existing.nonce + '.json'), 'utf8'), original);
  assert.equal(ticketCreates(env).length, 2);
});

test('dangling, foreign and malformed recent-report pointers never reveal another report or reset the saved index', async t => {
  for (const change of ['foreign', 'dangling', 'malformed']) {
    const env = await prepared(t); const other = await openTicket(env, { userId: OTHER_USER_ID });
    await handle(env, ticketInteraction(env, other, 'close', { user: { id: OTHER_USER_ID } }));
    const state = await readState(env);
    delete state.latest[OTHER_USER_ID];
    state.latest[USER_ID] = change === 'malformed' ? { nonce: 'broken', order: other.channelId }
      : { nonce: change === 'dangling' ? 'f'.repeat(24) : other.nonce, order: other.channelId };
    const bytes = JSON.stringify(state); const filename = path.join(env.dataDir, 'bug-reports.json');
    await fs.writeFile(filename, bytes);
    const before = env.guild.mutations.length;
    const click = interaction(env, 'pc:bugs:mine'); await handle(env, click);
    assert.doesNotMatch(click.calls.map(call => messageText(call.payload)).join('\n'), new RegExp(other.channelId));
    assert.equal(await fs.readFile(filename, 'utf8'), bytes);
    assert.equal(env.guild.mutations.length, before);
  }
});

test('a missing Bug Reports index with retained records cannot start a replacement setup', async t => {
  const env = await prepared(t); const report = await openTicket(env);
  const filename = path.join(env.dataDir, 'bug-reports.json');
  const original = await fs.readFile(path.join(env.dataDir, 'bug-reports', 'reports', report.nonce + '.json'), 'utf8');
  const before = env.guild.mutations.length;
  await fs.unlink(filename);
  assert.equal((await run(env)).code, 'STATE_INVALID');
  await assert.rejects(fs.access(filename), { code: 'ENOENT' });
  assert.equal(env.guild.mutations.length, before);
  assert.equal(await fs.readFile(path.join(env.dataDir, 'bug-reports', 'reports', report.nonce + '.json'), 'utf8'), original);
});

test('all private Bug actions require the exact fetched summary ID and preserve uncertain or contradictory fetch outcomes', async t => {
  for (const change of ['null', 'wrong-id', 'contradictory-unknown']) {
    const env = await prepared(t); const report = await openTicket(env);
    const channel = env.guild.channels.cache.get(report.channelId);
    const original = channel.messages.cache.get(report.messageId);
    const recordFile = path.join(env.dataDir, 'bug-reports', 'reports', report.nonce + '.json');
    const indexFile = path.join(env.dataDir, 'bug-reports.json');
    const recordBytes = await fs.readFile(recordFile, 'utf8'); const indexBytes = await fs.readFile(indexFile, 'utf8');
    channel.messages.fetch = async () => {
      if (change === 'null') return null;
      if (change === 'wrong-id') return { ...original, id: '400000000000000999' };
      throw Object.assign(new Error('Contradictory private transport result'), { code: 10008, status: 503 });
    };
    const before = env.guild.mutations.length;
    const claim = ticketInteraction(env, report, 'claim', { user: { id: SECOND_ADMIN_ID }, memberPermissions: new PermissionsBitField([P.Administrator]) });
    await handle(env, claim);
    assert.equal(env.guild.mutations.length, before, change);
    assert.equal(await fs.readFile(recordFile, 'utf8'), recordBytes, change);
    assert.equal(await fs.readFile(indexFile, 'utf8'), indexBytes, change);
    const mine = interaction(env, 'pc:bugs:mine'); await handle(env, mine);
    const text = mine.calls.map(call => messageText(call.payload)).join('\n');
    assert.doesNotMatch(text, new RegExp(report.channelId));
    if (change === 'contradictory-unknown') {
      assert.match(text, /could not be checked/);
      assert.doesNotMatch(text, /no longer available|Contradictory|503/);
    }
  }
});

const REPORT_BYTE_LIMIT = 4 * 1024 * 1024;
async function paddedReport(env, report, remaining = 80) {
  const filename = path.join(env.dataDir, 'bug-reports', 'reports', report.nonce + '.json');
  report.retainedMetadata = '';
  report.retainedMetadata = 'x'.repeat(REPORT_BYTE_LIMIT - remaining - Buffer.byteLength(JSON.stringify(report, null, 2) + '\n'));
  const source = JSON.stringify(report, null, 2) + '\n';
  await fs.writeFile(filename, source);
  assert.equal(Buffer.byteLength(source), REPORT_BYTE_LIMIT - remaining);
  return { filename, source };
}

test('close and reopen preflight the complete record before saving intent or changing permissions at the byte limit', async t => {
  for (const action of ['close', 'reopen']) {
    const env = await prepared(t);
    let report = await openTicket(env);
    if (action === 'reopen') {
      await handle(env, ticketInteraction(env, report, 'close'));
      report = await readReport(env, report.nonce);
    }
    const { filename, source } = await paddedReport(env, report);
    const state = await readState(env);
    const mutations = env.guild.mutations.length;
    const click = ticketInteraction(env, report, action);
    await handle(env, click);
    assert.match(click.calls.map(call => messageText(call.payload)).join('\n'), /cannot safely save another update/);
    assert.equal(await fs.readFile(filename, 'utf8'), source, action);
    assert.deepEqual(await readState(env), state, action);
    assert.equal(env.guild.mutations.length, mutations, action);
    assert.equal(env.guild.channels.cache.get(report.channelId).permissionsFor({ id: USER_ID }).has(P.SendMessages), action === 'close');
  }
});

test('a blocked close recovery preserves the original durable intent and the active reservation', async t => {
  const env = await prepared(t);
  const report = await openTicket(env);
  report.status = 'closing'; report.closeRequestedBy = OTHER_USER_ID; report.transitionId = 'a'.repeat(24);
  report.workflow.lastActionId = '700000000000000998';
  const { filename, source } = await paddedReport(env, report);
  const mutations = env.guild.mutations.length;
  env.client = makeClient([env.guild]);
  assert.equal((await run(env)).code, 'REPORT_RECORD_CAPACITY');
  assert.equal(await fs.readFile(filename, 'utf8'), source);
  assert.equal((await readState(env)).active[USER_ID], report.nonce);
  assert.equal(env.guild.mutations.length, mutations);
  assert.equal(env.guild.channels.cache.get(report.channelId).permissionsFor({ id: USER_ID }).has(P.SendMessages), true);
});

test('blocked reopen recovery preserves both index-only and already saved record intent before any mutation', async t => {
  for (const stage of ['index-only', 'record']) {
    const env = await prepared(t);
    let report = await openTicket(env);
    await handle(env, ticketInteraction(env, report, 'close'));
    report = await readReport(env, report.nonce);
    const intent = { reportNonce: report.nonce, actorId: OTHER_USER_ID, eventId: 'b'.repeat(24), interactionId: '700000000000000999' };
    const state = await readState(env);
    state.active[USER_ID] = report.nonce; state.pendingReopens = { [USER_ID]: intent };
    await fs.writeFile(path.join(env.dataDir, 'bug-reports.json'), JSON.stringify(state));
    if (stage === 'record') {
      report.status = 'reopening'; report.reopenRequestedBy = intent.actorId; report.transitionId = intent.eventId;
      report.workflow.lastActionId = intent.interactionId;
    }
    const { filename, source } = await paddedReport(env, report);
    const mutations = env.guild.mutations.length;
    env.client = makeClient([env.guild]);
    assert.equal((await run(env)).code, 'REPORT_RECORD_CAPACITY', stage);
    assert.equal(await fs.readFile(filename, 'utf8'), source, stage);
    const savedState = await readState(env);
    assert.equal(savedState.active[USER_ID], report.nonce, stage);
    assert.deepEqual(savedState.pendingReopens[USER_ID], intent, stage);
    assert.equal(env.guild.mutations.length, mutations, stage);
    assert.equal(env.guild.channels.cache.get(report.channelId).permissionsFor({ id: USER_ID }).has(P.SendMessages), false);
  }
});

test('bounded report writes reject an oversized note without consuming the form or replacing saved evidence', async t => {
  const env = await prepared(t);
  const report = await openTicket(env);
  const { filename, source } = await paddedReport(env, report);
  const modal = await actionModal(env, report, 'details');
  const formFile = path.join(env.dataDir, 'bug-reports', 'actions', USER_ID + '.json');
  const beforeForm = await fs.readFile(formFile, 'utf8');
  const mutations = env.guild.mutations.length;
  const submitted = actionSubmission(env, report, modal, '界'.repeat(1000));
  await handle(env, submitted);
  assert.match(submitted.calls.map(call => messageText(call.payload)).join('\n'), /cannot safely save another update/);
  assert.equal(await fs.readFile(filename, 'utf8'), source);
  assert.equal(await fs.readFile(formFile, 'utf8'), beforeForm);
  assert.equal((await readState(env)).active[USER_ID], report.nonce);
  assert.equal(env.guild.mutations.length, mutations);
});

test('a new question or detail cannot consume the record space needed to close an otherwise closable report', async t => {
  for (const route of ['details', 'info']) {
    const env = await prepared(t);
    const report = await openTicket(env);
    const { filename, source } = await paddedReport(env, report, 2800);
    const changes = route === 'info' ? administrator(OTHER_USER_ID) : {};
    const userId = route === 'info' ? OTHER_USER_ID : USER_ID;
    const modal = await actionModal(env, report, route, changes);
    const formFile = path.join(env.dataDir, 'bug-reports', 'actions', userId + '.json');
    const formBefore = await fs.readFile(formFile, 'utf8');
    const mutations = env.guild.mutations.length;
    const submitted = actionSubmission(env, report, modal, 'a'.repeat(1000), changes);
    await handle(env, submitted);
    assert.match(submitted.calls.map(call => messageText(call.payload)).join('\n'), /cannot safely save another update/);
    assert.equal(await fs.readFile(filename, 'utf8'), source, route);
    assert.equal(await fs.readFile(formFile, 'utf8'), formBefore, route);
    assert.equal(env.guild.mutations.length, mutations, route);
    await handle(env, ticketInteraction(env, report, 'close'));
    const closed = await readReport(env, report.nonce);
    assert.equal(closed.status, 'closed', route);
    assert.equal(closed.retainedMetadata, report.retainedMetadata, route);
    assert.equal(closed.workflow.history.at(-1).kind, 'closed', route);
    assert.equal(closed.workflow.history.length, report.workflow.history.length + 1, route);
    assert.equal((await readState(env)).active[USER_ID], undefined, route);
  }
});

test('a new claim or release reserves the eventual close before changing assignment or saved activity', async t => {
  for (const action of ['claim', 'release']) {
    const env = await prepared(t);
    let report = await openTicket(env);
    if (action === 'release') {
      await handle(env, ticketInteraction(env, report, 'claim', administrator(OTHER_USER_ID)));
      report = await readReport(env, report.nonce);
    }
    const { filename, source } = await paddedReport(env, report, 1400);
    const mutations = env.guild.mutations.length;
    const click = ticketInteraction(env, report, action, administrator(OTHER_USER_ID));
    await handle(env, click);
    assert.match(click.calls.map(call => messageText(call.payload)).join('\n'), /cannot safely save another update/);
    assert.equal(await fs.readFile(filename, 'utf8'), source, action);
    assert.equal(env.guild.mutations.length, mutations, action);
    await handle(env, ticketInteraction(env, report, 'close'));
    const closed = await readReport(env, report.nonce);
    assert.equal(closed.status, 'closed', action);
    assert.equal(closed.workflow.assigneeId, report.workflow.assigneeId, action);
    assert.equal(closed.workflow.history.length, report.workflow.history.length + 1, action);
    assert.equal((await readState(env)).active[USER_ID], undefined, action);
  }
});

test('an already saved note can recover its unconsumed form without applying the new-note close reserve retroactively', async t => {
  const env = await prepared(t);
  const report = await openTicket(env);
  const modal = await actionModal(env, report, 'details');
  const formId = modal.custom_id.slice('pc:bugs:action_submit:'.length);
  const entry = { id: formId, kind: 'add_details', actorId: USER_ID, at: new Date(env.time).toISOString(), text: 'Previously accepted details.' };
  report.workflow.history.push(entry); report.workflow.lastNote = entry; report.workflow.revision++;
  const { filename } = await paddedReport(env, report, 100);
  env.client = makeClient([env.guild]);
  const submitted = actionSubmission(env, report, modal, entry.text);
  await handle(env, submitted);
  const saved = await readReport(env, report.nonce);
  assert.deepEqual(saved.workflow.history, report.workflow.history);
  assert.equal(saved.retainedMetadata, report.retainedMetadata);
  assert.equal(saved.workflow.renderedRevision, saved.workflow.revision);
  assert.equal(JSON.parse(await fs.readFile(path.join(env.dataDir, 'bug-reports', 'actions', USER_ID + '.json'), 'utf8')).consumed, true);
  assert.ok((await fs.stat(filename)).size <= REPORT_BYTE_LIMIT);
  assert.match(submitted.calls.map(call => messageText(call.payload)).join('\n'), /Your update is saved/);
});

test('a large preserved archive with enough room can reopen and close again without losing metadata or files', async t => {
  const env = await prepared(t);
  const original = await openTicket(env, { files: [attachment(env)] });
  await handle(env, ticketInteraction(env, original, 'close'));
  const archived = await readReport(env, original.nonce);
  await paddedReport(env, archived, 4096);
  const metadata = archived.retainedMetadata;
  for (const action of ['reopen', 'close']) {
    await handle(env, ticketInteraction(env, original, action));
    const saved = await readReport(env, original.nonce);
    assert.equal(saved.status, action === 'reopen' ? 'open' : 'closed');
    assert.equal(saved.retainedMetadata, metadata);
    assert.equal(saved.channelId, original.channelId); assert.equal(saved.messageId, original.messageId);
    assert.deepEqual(saved.files, original.files);
    assert.ok(Buffer.byteLength(JSON.stringify(saved, null, 2) + '\n') <= REPORT_BYTE_LIMIT);
    assert.equal(env.guild.channels.cache.get(saved.channelId).messages.cache.get(saved.messageId).attachments.size, 1);
  }
  assert.equal((await readState(env)).active[USER_ID], undefined);
  assert.equal(env.downloads.length, 1);
  assert.equal(ticketCreates(env).length, 1); assert.equal(ticketSends(env).length, 1);
});

test('maximum existing UTF-16 history remains readable and closable within the report byte budget', async t => {
  const env = await prepared(t);
  const report = await openTicket(env);
  // Earlier accepted text can contain lone UTF-16 units, serialized as six
  // bytes each. Preserve these records rather than silently rewriting notes.
  report.workflow.history = Array.from({ length: 499 }, (_, index) => ({
    id: index.toString(16).padStart(24, '0'), kind: 'add_details', actorId: USER_ID,
    at: new Date(env.time).toISOString(), text: '\uD800'.repeat(1000),
  }));
  report.workflow.lastNote = report.workflow.history.at(-1);
  report.workflow.revision = 499; report.workflow.renderedRevision = null;
  const filename = path.join(env.dataDir, 'bug-reports', 'reports', report.nonce + '.json');
  await fs.writeFile(filename, JSON.stringify(report, null, 2) + '\n');
  assert.ok((await fs.stat(filename)).size > 3_000_000);
  await handle(env, ticketInteraction(env, report, 'close'));
  const saved = await readReport(env, report.nonce);
  assert.equal(saved.status, 'closed');
  assert.equal(saved.workflow.history.length, 500);
  assert.deepEqual(saved.workflow.history.slice(0, 499), report.workflow.history);
  assert.equal(saved.workflow.history.at(-1).kind, 'closed');
  assert.ok((await fs.stat(filename)).size < REPORT_BYTE_LIMIT);
  assert.equal((await readState(env)).active[USER_ID], undefined);
});

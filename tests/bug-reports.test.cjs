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
        guild.mutations.push({ method: 'channel.edit', id: channelId, options: edit });
        for (const key of ['name', 'topic']) if (Object.hasOwn(edit, key)) channel[key] = edit[key];
        if (Object.hasOwn(edit, 'permissionOverwrites')) channel.permissionOverwrites.cache = overwrites(edit.permissionOverwrites);
        if (Object.hasOwn(edit, 'parent')) {
          channel.parentId = edit.parent?.id ?? edit.parent;
          channel.parent = channels.get(channel.parentId);
        }
        return channel;
      },
      delete() { throw new Error('Reports must be archived, never deleted.'); },
    };
    channel.permissionOverwrites.set = async raw => channel.edit({ permissionOverwrites: raw });
    channel.permissionOverwrites.edit = async (target, changes, editOptions) => {
      assert.equal(editOptions?.type, OverwriteType.Member, 'Closing a report must identify its uncached opener as a member overwrite.');
      const targetId = target?.id ?? target;
      const current = channel.permissionOverwrites.cache.get(targetId) || { id: targetId, type: 1, allow: new PermissionsBitField(), deny: new PermissionsBitField() };
      for (const [permission, value] of Object.entries(changes)) {
        const bit = P[permission];
        if (value === true) { current.allow.add(bit); current.deny.remove(bit); }
        else if (value === false) { current.allow.remove(bit); current.deny.add(bit); }
        else { current.allow.remove(bit); current.deny.remove(bit); }
      }
      channel.permissionOverwrites.cache.set(targetId, current);
      return channel.edit({ permissionOverwrites: [...channel.permissionOverwrites.cache.values()] });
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
          assert.equal(authorId, BOT_ID);
          validateV2(edit);
          guild.mutations.push({ method: 'message.edit', channelId, id: message.id, payload: edit });
          message.components = clone(edit.components);
          message.flags = new MessageFlagsBitField(edit.flags);
          if (Array.isArray(edit.attachments)) {
            const retained = new Set(edit.attachments.map(item => item.id));
            message.attachments = message.attachments.filter((_, attachmentId) => retained.has(attachmentId));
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
  const env = { dataDir, guild, client: makeClient([guild]), time: Date.now(), downloads: [], fileBytes: new Map() };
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
    client: env.client, guildId: GUILD_ID, guild: env.guild, channelId: SOURCE_ID, channel: env.guild.source,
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

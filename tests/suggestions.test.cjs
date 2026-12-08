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
const { provisionSuggestions, handleSuggestionInteraction } = require('../bot/suggestions.cjs');
const {
  SUGGESTION_IDS: IDS, buildSuggestionPanel, buildSuggestionModal, buildSuggestionCard,
  buildSuggestionHelp, buildMySuggestions, buildSuggestionStatus, buildSuggestionHistory,
  buildSuggestionReviewModal, buildSuggestionReviews, SUGGESTION_REVIEW_LIMITS,
} = require('../bot/suggestion-content.cjs');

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
  everyone.guild = { id };
  value.administrators = new Set([ADMIN_ID, OTHER_USER_ID]);
  value.authorityReads = [];
  value.fetch = async () => {
    value.ioGuard?.(); value.authorityReads.push('guild');
    if (value.authorityError) throw value.authorityError;
    return { id, ownerId: value.currentOwnerId ?? value.ownerId };
  };
  value.roles.fetch = async () => {
    value.ioGuard?.(); value.authorityReads.push('roles');
    return new Collection([[id, everyone]]);
  };
  value.members.fetch = async options => {
    value.ioGuard?.(); value.authorityReads.push('member');
    assert.deepEqual(options, { user: options.user, force: true, cache: false });
    return { id: options.user, guild: { id }, user: { id: options.user, bot: false },
      permissions: new PermissionsBitField(value.administrators.has(options.user) ? P.Administrator : 0n) };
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
  value.channels.create = async () => { throw new Error('Suggestions must never create a channel.'); };
  value.channel = value.addChannel(CHANNEL_ID);
  value.addChannel(OTHER_CHANNEL_ID);
  return value;
}
async function environment(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pet-crackers-suggestions-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const primary = guild();
  const other = guild(OTHER_GUILD_ID);
  const client = { user: { id: BOT_ID }, guilds: { cache: new Collection([[GUILD_ID, primary], [OTHER_GUILD_ID, other]]) } };
  const env = { dataDir, guild: primary, other, client, time: Date.now(), nextInteraction: 500000000000000000n };
  await fs.writeFile(path.join(dataDir, 'server-layout.json'), JSON.stringify({ schema: 1, guildId: GUILD_ID,
    categoryIds: {}, channelIds: { suggestions: CHANNEL_ID }, completedVersion: null }));
  return env;
}
const options = env => ({ dataDir: env.dataDir, now: () => env.time });
const run = env => provisionSuggestions(env.client, options(env));
const handle = (env, interaction) => handleSuggestionInteraction(interaction, options(env));
const readIndex = env => fs.readFile(path.join(env.dataDir, 'suggestions.json'), 'utf8').then(JSON.parse);
const readIdea = (env, nonce) => fs.readFile(path.join(env.dataDir, 'suggestions', 'items', nonce + '.json'), 'utf8').then(JSON.parse);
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
async function openForm(env, userId = USER_ID) {
  const event = interaction(env, IDS.submit, { user: { id: userId } });
  assert.equal(await handle(env, event), true);
  assert.equal(event.calls[0]?.action, 'modal');
  return event.calls[0].payload.custom_id.slice(IDS.formPrefix.length);
}
function submit(env, nonce, changes = {}) {
  const values = { title: 'Favourite pets filter', idea: 'Add a favourite-pets filter to the inventory.',
    benefit: 'Find our favourite pets faster.', ...changes.values };
  const fields = new ModalSubmitFields(Object.entries(values).map(([customId, value]) => ({
    type: ComponentType.Label, component: { type: ComponentType.TextInput, customId, value },
  })));
  return interaction(env, IDS.formPrefix + nonce, { isButton: () => false, isModalSubmit: () => true, fields, ...changes });
}
async function publish(env, userId = USER_ID, values = {}) {
  const nonce = await openForm(env, userId);
  await handle(env, submit(env, nonce, { user: { id: userId }, values }));
  return readIdea(env, nonce);
}
function cardAction(env, idea, action, changes = {}) {
  const select = action === 'status';
  const prefix = action === 'up' ? IDS.upPrefix : action === 'down' ? IDS.downPrefix : IDS.statusPrefix;
  return interaction(env, prefix + idea.nonce, {
    message: env.guild.channel.messages.cache.get(idea.messageId),
    isButton: () => !select, isStringSelectMenu: () => select, ...changes,
  });
}
function statusAction(env, idea, status, changes = {}) {
  return cardAction(env, idea, 'status', { user: { id: ADMIN_ID }, memberPermissions: new PermissionsBitField(P.Administrator),
    values: [status], ...changes });
}
async function openReview(env, idea, status, changes = {}) {
  const event = statusAction(env, idea, status, changes);
  await handle(env, event);
  assert.equal(event.calls[0]?.action, 'modal');
  return event.calls[0].payload.custom_id;
}
function reviewSubmission(env, idea, customId, changes = {}) {
  const fields = new ModalSubmitFields([{ type: ComponentType.Label, component: { type: ComponentType.TextInput,
    customId: 'reason', value: changes.reason ?? 'The team reviewed this idea and explains its next step.' } }]);
  return interaction(env, customId, { user: { id: ADMIN_ID }, memberPermissions: new PermissionsBitField(P.Administrator),
    message: env.guild.channel.messages.cache.get(idea.messageId), fields, isButton: () => false,
    isModalSubmit: () => true, isStringSelectMenu: () => false, ...changes });
}
async function review(env, idea, status, changes = {}) {
  const id = await openReview(env, idea, status, changes);
  const event = reviewSubmission(env, idea, id, changes);
  await handle(env, event);
  return event;
}
function responseText(event) { return event.calls.filter(call => call.action === 'reply').map(call => messageText(call.payload)).join('\n'); }
function navigate(env, previous, action, changes = {}) {
  const message = clone(previous.replyMessage);
  const customId = message.components.flatMap(component => component.components || [])
    .find(component => component.custom_id?.endsWith(':' + action)).custom_id;
  return interaction(env, customId, { message, ...changes });
}

test('My Suggestions pages beyond ten own ideas without exposing other authors or mutating public records', async t => {
  const env = await prepared(t);
  const ideas = [];
  for (let index = 0; index < 11; index++) {
    const idea = await publish(env, USER_ID, { title: 'Own saved idea ' + index });
    await review(env, idea, 'added');
    ideas.push(await readIdea(env, idea.nonce));
    env.time += 600_001;
  }
  await publish(env, OTHER_USER_ID, { title: 'Another member saved idea' });
  const originalIndex = await readIndex(env);
  const mutations = env.guild.mutations.length;
  const first = interaction(env, IDS.mine);
  await handle(env, first);
  assert.match(responseText(first), /Page 1 of 3 · 11 results/);
  assert.match(responseText(first), /Own saved idea 10/);
  assert.equal(responseText(first).includes('Another member saved idea'), false);
  validateV2(first.calls.at(-1).payload);
  const second = navigate(env, first, 'next');
  await handle(env, second);
  assert.match(responseText(second), /Page 2 of 3 · 11 results/);
  assert.match(responseText(second), /Own saved idea 5/);
  const third = navigate(env, second, 'next');
  await handle(env, third);
  assert.match(responseText(third), /Page 3 of 3 · 11 results/);
  assert.match(responseText(third), /Own saved idea 0/);
  assert.equal(third.replyMessage.id, first.replyMessage.id);
  const controls = third.replyMessage.components.flatMap(component => component.components || []);
  assert.ok(controls.some(component => component.label === 'Next' && component.disabled));
  assert.equal(controls.some(component => component.type === ComponentType.StringSelect), false);
  env.guild.channel.messages.cache.delete(ideas[0].messageId);
  const refresh = navigate(env, third, 'refresh');
  await handle(env, refresh);
  assert.match(responseText(refresh), /Original message unavailable/);
  assert.equal(responseText(refresh).includes('Own saved idea 0'), false);
  assert.equal(env.guild.mutations.length, mutations);
  assert.deepEqual(await readIndex(env), originalIndex);
  for (const idea of ideas) assert.deepEqual(await readIdea(env, idea.nonce), idea);
});

test('private suggestion navigation rechecks public channel access before showing saved content', async t => {
  const env = await prepared(t);
  const idea = await publish(env, USER_ID, { title: 'Visibility-sensitive title' });
  const first = interaction(env, IDS.mine);
  await handle(env, first);
  env.guild.roles.everyone.permissions = new PermissionsBitField([P.SendMessages, P.ReadMessageHistory]);
  const refresh = navigate(env, first, 'refresh');
  await handle(env, refresh);
  assert.equal(refresh.calls[0].action, 'deferUpdate');
  assert.match(responseText(refresh), /could not be loaded/);
  assert.equal(responseText(refresh).includes('Visibility-sensitive title'), false);
  assert.equal(refresh.replyMessage, undefined);
  assert.deepEqual(await readIdea(env, idea.nonce), idea);
});

test('five worst-case own-suggestion history rows serialize through the real SDK within V2 limits', () => {
  const idea = { nonce: 'c'.repeat(24), guildId: GUILD_ID, channelId: CHANNEL_ID,
    messageId: '400000000000000001', title: '@everyone **[]**'.repeat(20), status: 'planned',
    statusBy: ADMIN_ID, statusAt: Date.now(), votes: { [USER_ID]: { choice: 'up' } }, historyAvailability: 'visible' };
  validateV2(buildSuggestionHistory({ ideas: Array(5).fill(idea) }));
});

test('uncertain initial acknowledgements never trigger a second response or consume a suggestion action', async t => {
  const env = await prepared(t);
  const fail = flag => async function (payload) {
    this.calls.push({ action: 'defer', payload });
    this.deferred = flag;
    throw Object.assign(new Error('Unknown acknowledgement outcome'), { code: 'ECONNRESET' });
  };
  const id = await openForm(env);
  for (const flag of [false, true]) {
    const event = submit(env, id, { deferReply: fail(flag) });
    env.guild.ioGuard = () => assert.fail('Failed ACK must not reach Discord mutations.');
    await handle(env, event);
    assert.equal(event.calls.length, 1);
    assert.deepEqual((await readIndex(env)).ideas, {});
  }
  delete env.guild.ioGuard;
  const idea = await publish(env);
  const reviewId = await openReview(env, idea, 'added');
  for (const event of [cardAction(env, idea, 'up', { deferReply: fail(false) }),
    reviewSubmission(env, idea, reviewId, { deferReply: fail(true) })]) {
    env.guild.ioGuard = () => assert.fail('Failed ACK must not fetch or edit a card.');
    await handle(env, event);
    assert.equal(event.calls.length, 1);
  }
  const saved = await readIdea(env, idea.nonce);
  assert.deepEqual(saved.votes, {});
  assert.equal(saved.status, 'under_review');
  assert.equal(saved.revision, 0);
});

test('a lost native suggestion-modal response is not followed by another initial reply', async t => {
  const env = await prepared(t);
  for (const flag of [false, true]) {
    const event = interaction(env, IDS.submit, { async showModal(modal) {
      this.calls.push({ action: 'modal', payload: modal.toJSON() }); this.replied = flag;
      throw Object.assign(new Error('Lost modal response'), { code: 'ECONNRESET' });
    } });
    env.guild.ioGuard = () => assert.fail('Opening the form is local-only.');
    await handle(env, event);
    assert.equal(event.calls.length, 1);
    assert.equal(event.calls[0].action, 'modal');
  }
  assert.equal(sends(env).length, 1);
  assert.deepEqual((await readIndex(env)).ideas, {});
});

test('real Discord builders serialize flat panels, public native modal, bounded escaped cards and private replies', () => {
  const nonce = 'a'.repeat(24);
  const idea = { nonce, authorId: USER_ID, title: '*'.repeat(100), idea: '<@everyone>'.repeat(100),
    benefit: '['.repeat(500), status: 'planned', votes: { [USER_ID]: { choice: 'up' } },
    guildId: GUILD_ID, channelId: CHANNEL_ID, messageId: '400000000000000001', statusBy: ADMIN_ID, statusAt: Date.now() };
  const client = new Client({ intents: [] });
  for (const payload of [buildSuggestionPanel(), buildSuggestionCard({ idea }), buildSuggestionHelp(),
    buildMySuggestions([idea]), buildSuggestionStatus({ text: 'Saved.', idea })]) {
    validateV2(payload);
    assert.ok(MessagePayload.create({ client }, payload).resolveBody().body.flags & MessageFlags.IsComponentsV2);
  }
  const card = buildSuggestionCard({ idea });
  assert.equal(messageText(card).includes('@everyone'), false);
  assert.ok(messageText(card).includes('<@' + USER_ID + '>'));
  const modal = new ModalBuilder(buildSuggestionModal({ nonce }).toJSON()).toJSON();
  assert.equal(modal.components.length, 3);
  assert.equal(modal.components[0].component.max_length, 100);
  assert.equal(modal.components[1].component.max_length, 1000);
  assert.equal(modal.components[2].component.max_length, 500);
  assert.equal(modal.components[2].component.required, false);
  assert.match(modal.components[0].description, /public/i);
  assert.ok(modal.components.every(component => component.type === ComponentType.Label));
});

test('provisions one owned panel only in the saved public suggestions channel', async t => {
  const env = await prepared(t);
  assert.equal((await run(env)).status, 'complete');
  assert.equal(sends(env).length, 1);
  assert.equal(edits(env).length, 0);
  assert.equal(sends(env)[0].channelId, CHANNEL_ID);
  assert.equal(env.other.mutations.length, 0);
  const panel = JSON.parse(await fs.readFile(path.join(env.dataDir, 'suggestions-panel.json'), 'utf8'));
  assert.equal(panel.messageId, env.guild.channel.messages.cache.first().id);
});

test('never publishes in a private channel or guesses a replacement channel', async t => {
  const env = await environment(t);
  env.guild.roles.everyone.permissions.remove(P.ViewChannel);
  const result = await run(env);
  assert.equal(result.status, 'pending');
  assert.equal(result.code, 'PRIVATE_CHANNEL_CONFLICT');
  assert.equal(sends(env).length, 0);
  env.guild.roles.everyone.permissions.add(P.ViewChannel);
  env.guild.channels.cache.delete(CHANNEL_ID);
  assert.equal((await run(env)).code, 'SAVED_CHANNEL_UNAVAILABLE');
  assert.equal(sends(env).length, 0);
});

test('opens the modal without REST calls and binds its persisted nonce to actor, guild, channel, source and expiry', async t => {
  const env = await prepared(t);
  env.guild.ioGuard = () => { throw new Error('No remote request before showing the modal.'); };
  const nonce = await openForm(env);
  const form = JSON.parse(await fs.readFile(path.join(env.dataDir, 'suggestions', 'forms', USER_ID + '.json'), 'utf8'));
  assert.equal(form.nonce, nonce);
  assert.equal(form.userId, USER_ID);
  assert.equal(form.guildId, GUILD_ID);
  assert.equal(form.channelId, CHANNEL_ID);
  assert.equal(form.sourceMessageId, env.guild.channel.messages.cache.first().id);
  assert.equal(form.expiresAt, env.time + 15 * 60 * 1000);
});

test('acknowledges privately before submission I/O and publishes one escaped public idea', async t => {
  const env = await prepared(t);
  const nonce = await openForm(env);
  const event = submit(env, nonce, { values: { title: '@everyone [click](https://example.test)', benefit: '' } });
  env.guild.ioGuard = () => assert.equal(event.deferred, true);
  assert.equal(await handle(env, event), true);
  env.guild.ioGuard = null;
  const idea = await readIdea(env, nonce);
  assert.equal(idea.status, 'under_review');
  assert.equal(idea.authorId, USER_ID);
  assert.equal(idea.renderedRevision, 0);
  assert.equal(event.calls[0].action, 'defer');
  assert.equal(sends(env).length, 2);
  assert.equal(sends(env)[1].payload.nonce, nonce);
  assert.equal(sends(env)[1].channelId, CHANNEL_ID);
  assert.equal(messageText(sends(env)[1].payload).includes('@everyone'), false);
  assert.match(responseText(event), /now public/);
  assert.ok((await readIndex(env)).ideas[nonce]);
});

test('rejects actor, source, guild, expiry and replay mismatches without extra posts', async t => {
  const env = await prepared(t);
  const nonce = await openForm(env);
  for (const changes of [{ user: { id: OTHER_USER_ID } }, { guildId: OTHER_GUILD_ID }, { channelId: OTHER_CHANNEL_ID }]) {
    const event = submit(env, nonce, changes);
    await handle(env, event);
    assert.match(responseText(event), /expired|unavailable/);
  }
  assert.equal(sends(env).length, 1);
  const accepted = submit(env, nonce);
  await handle(env, accepted);
  assert.equal(sends(env).length, 2);
  const replay = submit(env, nonce);
  await handle(env, replay);
  assert.match(responseText(replay), /already used/);
  assert.equal(sends(env).length, 2);
  const expired = await openForm(env, OTHER_USER_ID);
  env.time += 15 * 60 * 1000;
  const event = submit(env, expired, { user: { id: OTHER_USER_ID } });
  await handle(env, event);
  assert.match(responseText(event), /expired/);
  assert.equal(sends(env).length, 2);
});

test('public submission revalidates visibility even if the form was opened while the channel was public', async t => {
  const env = await prepared(t);
  const nonce = await openForm(env);
  env.guild.roles.everyone.permissions.remove(P.ViewChannel);
  await handle(env, submit(env, nonce));
  assert.deepEqual((await readIndex(env)).ideas, {});
  assert.equal(sends(env).length, 1);
});

test('enforces ten-minute cooldown and three unresolved suggestions, releasing a slot after a team decision', async t => {
  const env = await prepared(t);
  const first = await publish(env);
  const tooSoon = submit(env, await openForm(env));
  await handle(env, tooSoon);
  assert.match(responseText(tooSoon), /10 minutes/);
  for (let count = 0; count < 2; count++) { env.time += 10 * 60 * 1000; await publish(env); }
  env.time += 10 * 60 * 1000;
  const fourth = submit(env, await openForm(env));
  await handle(env, fourth);
  assert.match(responseText(fourth), /3 unresolved/);
  assert.equal(Object.keys((await readIndex(env)).ideas).length, 3);
  await review(env, first, 'declined');
  await publish(env);
  assert.equal(Object.keys((await readIndex(env)).ideas).length, 4);
});

test('recovers a successful POST with a lost response from exact owned history without duplicating it', async t => {
  const env = await prepared(t);
  const nonce = await openForm(env);
  env.guild.loseSendResponseOnce = true;
  const event = submit(env, nonce);
  await handle(env, event);
  assert.match(responseText(event), /was saved/);
  assert.equal((await readIdea(env, nonce)).messageId, null);
  assert.equal(sends(env).length, 2);
  assert.equal((await run(env)).status, 'complete');
  const idea = await readIdea(env, nonce);
  assert.ok(idea.messageId);
  assert.equal(idea.renderedRevision, 0);
  assert.equal(sends(env).length, 2);
});

test('never repeats an uncertain POST even when no resulting message can be found', async t => {
  const env = await prepared(t);
  const nonce = await openForm(env);
  env.guild.rejectSendOnce = Object.assign(new Error('Ambiguous timeout'), { code: 'ETIMEDOUT' });
  await handle(env, submit(env, nonce));
  assert.equal((await readIdea(env, nonce)).messageAttempted, true);
  assert.equal((await run(env)).code, 'MESSAGE_CREATE_UNCERTAIN');
  assert.equal((await run(env)).code, 'MESSAGE_CREATE_UNCERTAIN');
  assert.equal(sends(env).length, 2);
});

test('a fresh never-attempted nonce can publish in a channel with more than 1000 unrelated messages', async t => {
  const env = await prepared(t);
  for (let count = 0; count < 1005; count++) env.guild.channel.addMessage({ components: [] }, OTHER_USER_ID);
  const originalFetch = env.guild.channel.messages.fetch;
  env.guild.channel.messages.fetch = async options => {
    assert.ok(typeof options === 'string' || options?.message, 'A never-attempted random nonce needs no history scan.');
    return originalFetch(options);
  };
  const idea = await publish(env);
  assert.ok(idea.messageId);
  assert.equal(idea.renderedRevision, 0);
  assert.equal(sends(env).length, 2);
});

test('an inconclusive message fetch never marks a valid card deleted or consumes a vote', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  const event = cardAction(env, idea, 'up');
  const originalFetch = env.guild.channel.messages.fetch;
  env.guild.channel.messages.fetch = async options => options?.message === idea.messageId ? null : originalFetch(options);
  await handle(env, event);
  const saved = await readIdea(env, idea.nonce);
  assert.equal(saved.unavailable, false);
  assert.deepEqual(saved.votes, {});
  assert.equal(sends(env).length, 2);
});

test('one member has one durable vote, with toggle, switch, replay and concurrent updates handled consistently', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  const up = cardAction(env, idea, 'up');
  await handle(env, up);
  assert.equal((await readIdea(env, idea.nonce)).votes[USER_ID].choice, 'up');
  await handle(env, cardAction(env, idea, 'down'));
  assert.equal((await readIdea(env, idea.nonce)).votes[USER_ID].choice, 'down');
  await handle(env, cardAction(env, idea, 'down'));
  assert.equal((await readIdea(env, idea.nonce)).votes[USER_ID].choice, null);
  await handle(env, cardAction(env, idea, 'up', { id: up.id }));
  assert.equal((await readIdea(env, idea.nonce)).votes[USER_ID].choice, null);
  await Promise.all([
    handle(env, cardAction(env, idea, 'up')),
    handle(env, cardAction(env, idea, 'up')),
    handle(env, cardAction(env, idea, 'down', { user: { id: OTHER_USER_ID } })),
  ]);
  const saved = await readIdea(env, idea.nonce);
  assert.equal(saved.votes[USER_ID].choice, null);
  assert.equal(saved.votes[OTHER_USER_ID].choice, 'down');
  assert.equal(saved.renderedRevision, saved.revision);
  const text = messageText(env.guild.channel.messages.cache.get(idea.messageId));
  assert.match(text, /0 upvotes · 1 downvotes/);
});

test('out-of-order private ACK responses do not reverse successive vote toggles or delay other ACKs', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  const first = cardAction(env, idea, 'up');
  const second = cardAction(env, idea, 'up');
  let releaseFirst;
  const blocked = new Promise(resolve => { releaseFirst = resolve; });
  const originalAck = first.deferReply;
  first.deferReply = async function (payload) {
    await originalAck.call(this, payload);
    await blocked;
  };
  const firstJob = handle(env, first);
  const secondJob = handle(env, second);
  assert.equal(first.deferred, true);
  assert.equal(second.deferred, true, 'A preceding action must not block this interaction’s acknowledgement.');
  await new Promise(resolve => setImmediate(resolve));
  releaseFirst();
  await Promise.all([firstJob, secondJob]);
  const saved = await readIdea(env, idea.nonce);
  assert.equal(saved.votes[USER_ID].choice, null);
  assert.equal(saved.votes[USER_ID].interactionId, second.id);
});

test('rejects bots, forged cards and nonadministrator status updates', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  const startingEdits = edits(env).length;
  const botVote = cardAction(env, idea, 'up', { user: { id: OTHER_USER_ID, bot: true } });
  await handle(env, botVote);
  assert.match(responseText(botVote), /Bots cannot/);
  const denied = statusAction(env, idea, 'added', { user: { id: OTHER_USER_ID }, memberPermissions: new PermissionsBitField() });
  await handle(env, denied);
  assert.match(responseText(denied), /administrators/);
  const original = env.guild.channel.messages.cache.get(idea.messageId);
  const human = env.guild.channel.addMessage(original, OTHER_USER_ID);
  assert.equal(await handle(env, cardAction(env, idea, 'up', { message: human })), false);
  const copy = env.guild.channel.addMessage(original);
  await handle(env, cardAction(env, idea, 'up', { message: copy }));
  assert.equal(edits(env).length, startingEdits);
  assert.equal((await readIdea(env, idea.nonce)).status, 'under_review');
  assert.deepEqual((await readIdea(env, idea.nonce)).votes, {});
});

test('administrator statuses persist actor and time, close voting and can reopen the same card', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  await review(env, idea, 'planned');
  await handle(env, cardAction(env, idea, 'up'));
  await review(env, idea, 'added');
  let saved = await readIdea(env, idea.nonce);
  assert.equal(saved.status, 'added');
  assert.equal(saved.statusBy, ADMIN_ID);
  assert.equal(saved.statusAt, env.time);
  const message = env.guild.channel.messages.cache.get(idea.messageId);
  const votes = message.components.find(component => component.type === ComponentType.ActionRow).components;
  assert.ok(votes.every(button => button.disabled));
  const event = cardAction(env, idea, 'down');
  await handle(env, event);
  assert.match(responseText(event), /Voting is closed/);
  assert.equal((await readIdea(env, idea.nonce)).votes[USER_ID].choice, 'up');
  await review(env, idea, 'under_review');
  await handle(env, cardAction(env, idea, 'down'));
  saved = await readIdea(env, idea.nonce);
  assert.equal(saved.votes[USER_ID].choice, 'down');
  assert.equal(saved.messageId, idea.messageId);
  assert.equal(sends(env).length, 2);
});

test('persists votes before editing and repairs stale displays after a restart without another vote', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  env.guild.rejectEditOnce = Object.assign(new Error('Temporary REST failure'), { status: 503 });
  const event = cardAction(env, idea, 'up');
  await handle(env, event);
  const saved = await readIdea(env, idea.nonce);
  assert.equal(saved.votes[USER_ID].choice, 'up');
  assert.ok(saved.renderedRevision < saved.revision);
  assert.match(responseText(event), /still refreshing/);
  delete require.cache[require.resolve('../bot/suggestions.cjs')];
  const restarted = require('../bot/suggestions.cjs');
  assert.equal((await restarted.provisionSuggestions(env.client, options(env))).status, 'complete');
  const repaired = await readIdea(env, idea.nonce);
  assert.equal(repaired.renderedRevision, repaired.revision);
  assert.equal(repaired.votes[USER_ID].choice, 'up');
  assert.equal(sends(env).length, 2);
});

test('does not recreate a manually deleted idea or panel and does not mutate a missing card', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  const event = cardAction(env, idea, 'up');
  env.guild.channel.messages.cache.delete(idea.messageId);
  await handle(env, event);
  assert.equal((await readIdea(env, idea.nonce)).unavailable, true);
  assert.deepEqual((await readIdea(env, idea.nonce)).votes, {});
  await run(env);
  assert.equal(sends(env).length, 2);
  const mine = interaction(env, IDS.mine);
  await handle(env, mine);
  assert.match(responseText(mine), /Original message unavailable/);
  env.guild.channel.messages.cache.delete(env.guild.channel.messages.cache.first().id);
  assert.equal((await run(env)).code, 'MESSAGE_UNAVAILABLE');
  assert.equal(sends(env).length, 2);
});

test('recovers an orphaned local record after a crash between record and index writes', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  const state = await readIndex(env);
  delete state.ideas[idea.nonce];
  await fs.writeFile(path.join(env.dataDir, 'suggestions.json'), JSON.stringify(state));
  assert.equal((await run(env)).status, 'complete');
  assert.equal((await readIndex(env)).ideas[idea.nonce].authorId, USER_ID);
  assert.equal(sends(env).length, 2);
});

test('My Suggestions stays private and only lists the requesting member’s recent ideas', async t => {
  const env = await prepared(t);
  const own = await publish(env, USER_ID, { title: 'My favourite pets' });
  await publish(env, OTHER_USER_ID, { title: 'A different member idea' });
  const mine = interaction(env, IDS.mine);
  env.guild.ioGuard = () => assert.equal(mine.deferred, true);
  await handle(env, mine);
  env.guild.ioGuard = null;
  assert.equal(mine.calls[0].action, 'defer');
  assert.ok(mine.calls[0].payload.flags & MessageFlags.Ephemeral);
  const text = responseText(mine);
  assert.match(text, /My favourite pets/);
  assert.equal(text.includes('A different member idea'), false);
  assert.ok(text.includes('/' + own.messageId));
  assert.equal(sends(env).length, 3);
});

test('corrupt persisted records fail closed without losing or replacing their original data', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  const filename = path.join(env.dataDir, 'suggestions', 'items', idea.nonce + '.json');
  const corrupt = { ...idea, authorId: OTHER_USER_ID };
  await fs.writeFile(filename, JSON.stringify(corrupt));
  const event = cardAction(env, idea, 'up');
  await handle(env, event);
  assert.match(responseText(event), /could not be completed/);
  assert.equal((await run(env)).code, 'STATE_INVALID');
  assert.equal(sends(env).length, 2);
  assert.equal((await readIdea(env, idea.nonce)).authorId, OTHER_USER_ID);
});

test('real SDK review modals and worst-case public notes/history remain bounded and mention-safe', () => {
  const review = { formNonce: 'a'.repeat(24), fromStatus: 'under_review', status: 'planned', by: ADMIN_ID,
    at: Date.now(), interactionId: '500000000000000001', reason: '@'.repeat(SUGGESTION_REVIEW_LIMITS.reason) };
  const idea = { nonce: 'b'.repeat(24), guildId: GUILD_ID, channelId: CHANNEL_ID, messageId: '400000000000000001',
    authorId: USER_ID, title: '*'.repeat(100), idea: '\\'.repeat(1000), benefit: '`'.repeat(500),
    status: 'planned', statusBy: ADMIN_ID, statusAt: review.at, votes: {}, reviews: [review], reviewCount: 1 };
  const modal = new ModalBuilder(buildSuggestionReviewModal({ nonce: review.formNonce, ideaNonce: idea.nonce, status: 'planned' }).toJSON()).toJSON();
  assert.equal(modal.components.length, 1);
  assert.equal(modal.components[0].type, ComponentType.Label);
  assert.equal(modal.components[0].component.max_length, 400);
  assert.equal(modal.components[0].component.required, true);
  assert.match(modal.components[0].description, /Planned.*public/);
  for (const payload of [buildSuggestionCard({ idea }), buildSuggestionHistory({ ideas: Array(5).fill({ ...idea, historyAvailability: 'visible' }) }),
    buildSuggestionReviews({ idea, reviews: Array(5).fill(review) }), buildSuggestionReviews({ unavailable: true })]) {
    validateV2(payload); assert.equal(messageText(payload).includes('@@'), false);
  }
  const selector = buildSuggestionCard({ idea }).components.flatMap(component => component.components || [])
    .find(component => component.type === ComponentType.StringSelect);
  assert.ok(selector.options.some(option => option.value === 'history'));
});

test('administrator review opens locally with actor/card/expiry/predecessor binding and no decision until submit', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  env.guild.ioGuard = () => assert.fail('Opening the review modal must not wait for Discord I/O.');
  const id = await openReview(env, idea, 'planned');
  env.guild.ioGuard = null;
  const form = JSON.parse(await fs.readFile(path.join(env.dataDir, 'suggestions', 'review-forms', ADMIN_ID + '.json'), 'utf8'));
  assert.equal(id, IDS.reviewFormPrefix + idea.nonce + ':' + form.nonce);
  assert.equal(form.sourceMessageId, idea.messageId); assert.equal(form.ideaNonce, idea.nonce);
  assert.equal(form.userId, ADMIN_ID); assert.equal(form.guildId, GUILD_ID); assert.equal(form.channelId, CHANNEL_ID);
  assert.equal(form.status, 'planned'); assert.equal(form.fromStatus, 'under_review');
  assert.equal(form.baseStatusInteractionId, null); assert.equal(form.expiresAt, env.time + 15 * 60_000);
  assert.equal(form.usedAt, null); assert.equal(form.reason, undefined);
  assert.deepEqual(await readIdea(env, idea.nonce), idea);
  const event = reviewSubmission(env, idea, id, { reason: 'We will prototype this feature after the first launch.' });
  env.guild.ioGuard = () => assert.equal(event.deferred, true);
  env.guild.beforeEdit = async message => {
    if (message.id !== idea.messageId) return;
    const saved = await readIdea(env, idea.nonce);
    assert.equal(saved.status, 'planned'); assert.equal(saved.reviews[0].interactionId, event.id);
  };
  await handle(env, event);
  assert.match(responseText(event), /public review was saved/);
  const saved = await readIdea(env, idea.nonce);
  assert.equal(saved.reviewCount, 1); assert.equal(saved.reviews.length, 1);
  assert.equal(saved.reviews[0].reason, 'We will prototype this feature after the first launch.');
  assert.match(messageText(env.guild.channel.messages.cache.get(idea.messageId)), /Team review/);
});

test('review forms reject invalid notes, wrong actor/source, expired/superseded forms and lost administrator permission', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  const id = await openReview(env, idea, 'added');
  const copy = env.guild.channel.addMessage(env.guild.channel.messages.cache.get(idea.messageId));
  const mutations = env.guild.mutations.length;
  for (const changes of [{ reason: '' }, { reason: ' \n\t' }, { reason: 'x'.repeat(401) },
    { reason: '\u0000\u202e' }, { user: { id: USER_ID }, memberPermissions: new PermissionsBitField(P.Administrator) },
    { message: copy }, { channelId: OTHER_CHANNEL_ID }, { guildId: OTHER_GUILD_ID, guild: env.other }]) {
    await handle(env, reviewSubmission(env, idea, id, changes));
    assert.deepEqual(await readIdea(env, idea.nonce), idea);
  }
  env.time += 15 * 60_000;
  const expired = reviewSubmission(env, idea, id); await handle(env, expired);
  assert.match(responseText(expired), /expired/);
  const older = await openReview(env, idea, 'added');
  const current = await openReview(env, idea, 'declined');
  const superseded = reviewSubmission(env, idea, older); await handle(env, superseded);
  assert.match(responseText(superseded), /no longer available/);
  const reviewer = { user: { id: OTHER_USER_ID }, memberPermissions: new PermissionsBitField(P.Administrator) };
  const delegated = await openReview(env, idea, 'added', reviewer);
  const removed = reviewSubmission(env, idea, delegated, { user: reviewer.user, memberPermissions: new PermissionsBitField() });
  await handle(env, removed);
  assert.match(responseText(removed), /administrators/);
  assert.deepEqual(await readIdea(env, idea.nonce), idea);
  assert.equal(env.guild.mutations.length, mutations);
  const valid = reviewSubmission(env, idea, current); await handle(env, valid);
  assert.equal((await readIdea(env, idea.nonce)).status, 'declined');
});

test('competing reviews preserve queue order before slow ACKs and reject a stale predecessor', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  const firstForm = await openReview(env, idea, 'planned');
  const secondReviewer = { user: { id: OTHER_USER_ID }, memberPermissions: new PermissionsBitField(P.Administrator) };
  const secondForm = await openReview(env, idea, 'declined', secondReviewer);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = reviewSubmission(env, idea, firstForm, { reason: 'First decision', async deferReply(payload) {
    this.calls.push({ action: 'defer', payload }); await gate; this.deferred = true;
  } });
  const second = reviewSubmission(env, idea, secondForm, { ...secondReviewer, reason: 'Outdated second decision' });
  const pending = handle(env, first); const concurrent = handle(env, second);
  assert.equal(first.calls[0].action, 'defer'); assert.equal(second.calls[0].action, 'defer');
  release(); await Promise.all([pending, concurrent]);
  const saved = await readIdea(env, idea.nonce);
  assert.equal(saved.status, 'planned'); assert.equal(saved.reviewCount, 1);
  assert.equal(saved.reviews[0].reason, 'First decision');
  assert.match(responseText(second), /newer team decision/);
  assert.equal(messageText(env.guild.channel.messages.cache.get(idea.messageId)).includes('Outdated second decision'), false);
});

test('votes while a review form is open remain valid and review replay never duplicates or replaces its note', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  const id = await openReview(env, idea, 'planned');
  await handle(env, cardAction(env, idea, 'up'));
  const event = reviewSubmission(env, idea, id, { reason: 'Keep this exact public explanation.' });
  env.guild.loseEditResponseOnce = true;
  await handle(env, event);
  let saved = await readIdea(env, idea.nonce);
  assert.equal(saved.status, 'planned'); assert.equal(saved.votes[USER_ID].choice, 'up');
  assert.equal(saved.reviewCount, 1); assert.ok(saved.renderedRevision < saved.revision);
  assert.match(responseText(event), /still refreshing/);
  // Simulate the narrow crash window after the record commit but before the
  // redundant consumed-form marker was saved.
  const filename = path.join(env.dataDir, 'suggestions', 'review-forms', ADMIN_ID + '.json');
  const form = JSON.parse(await fs.readFile(filename, 'utf8')); form.usedAt = null;
  await fs.writeFile(filename, JSON.stringify(form));
  const reads = env.guild.authorityReads.length;
  env.guild.ownerId = USER_ID; env.guild.administrators.delete(ADMIN_ID);
  env.guild.authorityError = new Error('Already committed decisions must not request new authority.');
  const duplicate = reviewSubmission(env, idea, id, { reason: 'A replay must not replace the first note.',
    memberPermissions: new PermissionsBitField() });
  await handle(env, duplicate);
  saved = await readIdea(env, idea.nonce);
  assert.equal(saved.reviewCount, 1); assert.equal(saved.reviews.length, 1);
  assert.equal(saved.reviews[0].reason, 'Keep this exact public explanation.');
  assert.equal(saved.renderedRevision, saved.revision);
  assert.match(responseText(duplicate), /already saved/);
  assert.equal(env.guild.authorityReads.length, reads);
  assert.equal(sends(env).length, 2);
});

test('uncertain review modal and submit ACKs do not send a second response or consume a decision', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  for (const flag of [false, true]) {
    const event = statusAction(env, idea, 'planned', { async showModal(modal) {
      this.calls.push({ action: 'modal', payload: modal.toJSON() }); this.replied = flag;
      throw new Error('Unknown modal outcome');
    } });
    await handle(env, event); assert.equal(event.calls.length, 1);
  }
  const id = await openReview(env, idea, 'planned');
  for (const flag of [false, true]) {
    const event = reviewSubmission(env, idea, id, { async deferReply(payload) {
      this.calls.push({ action: 'defer', payload }); this.deferred = flag;
      throw new Error('Unknown defer outcome');
    } });
    env.guild.ioGuard = () => assert.fail('Unconfirmed review ACK must not reach Discord.');
    await handle(env, event); assert.equal(event.calls.length, 1);
    assert.deepEqual(await readIdea(env, idea.nonce), idea);
  }
});

test('public review history is privately paginated for members, survives restart and never restores removed notes', async t => {
  const env = await prepared(t);
  const idea = await publish(env, USER_ID, { title: 'Reviewed community idea' });
  for (let index = 0; index < 6; index++) {
    await review(env, idea, index % 2 ? 'under_review' : 'planned', { reason: 'Public saved note ' + index });
    env.time += 1000;
  }
  const before = await readIdea(env, idea.nonce);
  const mutations = env.guild.mutations.length;
  const first = statusAction(env, idea, 'history', { user: { id: USER_ID }, memberPermissions: new PermissionsBitField() });
  await handle(env, first);
  assert.equal(first.calls[0].action, 'defer'); assert.match(responseText(first), /Page 1 of 2 · 6 results/);
  assert.match(responseText(first), /Public saved note 5/);
  assert.equal(responseText(first).includes('Public saved note 0'), false);
  const meta = JSON.parse(await fs.readFile(path.join(env.dataDir, 'community-history', 'suggestion-reviews', USER_ID + '.json'), 'utf8'));
  assert.deepEqual(meta.entity, { type: 'suggestion', id: idea.nonce });
  assert.equal(JSON.stringify(meta).includes('Public saved note'), false);
  delete require.cache[require.resolve('../bot/suggestions.cjs')];
  const restarted = require('../bot/suggestions.cjs');
  const second = navigate(env, first, 'next');
  await restarted.handleSuggestionInteraction(second, options(env));
  assert.match(responseText(second), /Page 2 of 2 · 6 results/);
  assert.match(responseText(second), /Public saved note 0/);
  assert.equal(second.replyMessage.id, first.replyMessage.id);
  env.guild.channel.messages.cache.delete(idea.messageId);
  const removed = navigate(env, second, 'refresh'); await handle(env, removed);
  assert.match(responseText(removed), /Original suggestion unavailable/);
  assert.equal(responseText(removed).includes('Public saved note'), false);
  assert.equal(responseText(removed).includes('Reviewed community idea'), false);
  assert.equal(env.guild.mutations.length, mutations);
  assert.deepEqual(await readIdea(env, idea.nonce), before);
});

test('reviews revalidate current public visibility and a deleted original before committing a decision', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  const id = await openReview(env, idea, 'added');
  env.guild.roles.everyone.permissions.remove(P.ViewChannel);
  await handle(env, reviewSubmission(env, idea, id));
  assert.deepEqual(await readIdea(env, idea.nonce), idea);
  env.guild.roles.everyone.permissions.add(P.ViewChannel);
  const source = clone(env.guild.channel.messages.cache.get(idea.messageId));
  env.guild.channel.messages.cache.delete(idea.messageId);
  const deleted = reviewSubmission(env, idea, id, { message: source }); await handle(env, deleted);
  const saved = await readIdea(env, idea.nonce);
  assert.equal(saved.status, 'under_review'); assert.equal(saved.reviewCount, 0); assert.deepEqual(saved.reviews, []);
  assert.equal(saved.unavailable, true); assert.equal(sends(env).length, 2);
});

test('legacy status records migrate additively and only the latest fifty public decisions are retained', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  const filename = path.join(env.dataDir, 'suggestions', 'items', idea.nonce + '.json');
  const legacy = { ...idea, status: 'planned', statusBy: ADMIN_ID, statusAt: env.time - 1000,
    statusInteractionId: '499999999999999999' };
  delete legacy.reviews; delete legacy.reviewCount;
  await fs.writeFile(filename, JSON.stringify(legacy));
  const empty = statusAction(env, idea, 'history'); await handle(env, empty);
  assert.match(responseText(empty), /No review notes have been saved yet/);
  for (let index = 0; index < 51; index++) {
    await review(env, idea, index % 2 ? 'planned' : 'under_review', { reason: 'Retained decision ' + index });
  }
  const saved = await readIdea(env, idea.nonce);
  assert.equal(saved.reviewCount, 51); assert.equal(saved.reviews.length, 50);
  assert.equal(saved.reviews[0].reason, 'Retained decision 1');
  assert.equal(saved.reviews.at(-1).reason, 'Retained decision 50');
  assert.equal(saved.authorId, idea.authorId); assert.deepEqual(saved.votes, idea.votes);
  assert.equal(sends(env).length, 2);
  const history = statusAction(env, idea, 'history'); await handle(env, history);
  assert.match(responseText(history), /latest 50 of 51 decisions are retained/);
  const corrupt = { ...saved, statusBy: OTHER_USER_ID };
  await fs.writeFile(filename, JSON.stringify(corrupt));
  const mutations = env.guild.mutations.length;
  const invalid = statusAction(env, idea, 'history'); await handle(env, invalid);
  assert.equal(responseText(invalid).includes('Retained decision'), false);
  assert.equal(env.guild.mutations.length, mutations);
  assert.deepEqual(JSON.parse(await fs.readFile(filename, 'utf8')), corrupt);
});

test('a queued review detects administrator rights revoked after the original interaction arrived', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  const reviewer = { user: { id: OTHER_USER_ID }, memberPermissions: new PermissionsBitField(P.Administrator) };
  const id = await openReview(env, idea, 'planned', reviewer);
  let release; let reached;
  const gate = new Promise(resolve => { release = resolve; });
  const editing = new Promise(resolve => { reached = resolve; });
  env.guild.beforeEdit = async () => { reached(); await gate; };
  const vote = cardAction(env, idea, 'up');
  const voting = handle(env, vote);
  await editing;
  const event = reviewSubmission(env, idea, id, { ...reviewer, reason: 'This queued review must be denied.' });
  const reviewing = handle(env, event);
  assert.equal(event.calls[0].action, 'defer');
  assert.equal(event.memberPermissions.has(P.Administrator), true, 'The signed interaction still has the old snapshot.');
  env.guild.administrators.delete(OTHER_USER_ID);
  release(); await Promise.all([voting, reviewing]);
  const saved = await readIdea(env, idea.nonce);
  assert.equal(saved.status, 'under_review'); assert.equal(saved.reviewCount, 0); assert.deepEqual(saved.reviews, []);
  assert.equal(saved.votes[USER_ID].choice, 'up');
  assert.match(responseText(event), /no longer have current server administrator access/);
  assert.deepEqual(env.guild.authorityReads, ['guild', 'roles', 'member']);
  assert.equal(edits(env).length, 1);
  const form = JSON.parse(await fs.readFile(path.join(env.dataDir, 'suggestions', 'review-forms', OTHER_USER_ID + '.json'), 'utf8'));
  assert.equal(form.usedAt, null);
});

test('uncertain fresh administrator reads fail closed without a review mutation or consumed form', async t => {
  const env = await prepared(t);
  const idea = await publish(env);
  const id = await openReview(env, idea, 'planned');
  const event = reviewSubmission(env, idea, id);
  env.guild.ioGuard = () => assert.equal(event.deferred, true);
  env.guild.authorityError = Object.assign(new Error('PRIVATE_AUTHORITY_RESPONSE'), { code: 'ECONNRESET' });
  const mutations = env.guild.mutations.length;
  await handle(env, event);
  assert.match(responseText(event), /administrator access could not be verified/);
  assert.equal(responseText(event).includes('PRIVATE_AUTHORITY_RESPONSE'), false);
  assert.deepEqual(await readIdea(env, idea.nonce), idea);
  assert.equal(env.guild.mutations.length, mutations);
  const form = JSON.parse(await fs.readFile(path.join(env.dataDir, 'suggestions', 'review-forms', ADMIN_ID + '.json'), 'utf8'));
  assert.equal(form.usedAt, null);
});

test('a suggestion privatized or deleted during the administrator lookup cannot receive a new review decision', async t => {
  for (const change of ['private', 'deleted']) {
    const env = await prepared(t);
    const idea = await publish(env);
    const id = await openReview(env, idea, 'planned');
    const source = clone(env.guild.channel.messages.cache.get(idea.messageId));
    const fetchMember = env.guild.members.fetch;
    env.guild.members.fetch = async options => {
      const member = await fetchMember(options);
      if (change === 'private') env.guild.roles.everyone.permissions.remove(P.ViewChannel);
      else env.guild.channel.messages.cache.delete(idea.messageId);
      return member;
    };
    const event = reviewSubmission(env, idea, id, { message: source, reason: 'A new decision must not pass a changed source.' });
    const mutations = env.guild.mutations.length;
    await handle(env, event);
    const saved = await readIdea(env, idea.nonce);
    assert.equal(saved.status, 'under_review'); assert.equal(saved.statusBy, null);
    assert.equal(saved.reviewCount, 0); assert.deepEqual(saved.reviews, []);
    assert.equal(saved.unavailable, change === 'deleted');
    assert.equal(saved.revision, idea.revision);
    assert.equal(env.guild.mutations.length, mutations);
    const form = JSON.parse(await fs.readFile(path.join(env.dataDir, 'suggestions', 'review-forms', ADMIN_ID + '.json'), 'utf8'));
    assert.equal(form.usedAt, null);
    if (change === 'private') assert.deepEqual(saved, idea);
  }
});

test('new suggestion reviews reject administrator revocation during final message or local form reads', async t => {
  for (const boundary of ['message', 'local']) await t.test(boundary, async () => {
    const env = await prepared(t); const idea = await publish(env);
    const id = await openReview(env, idea, 'planned');
    const formPath = path.join(env.dataDir, 'suggestions', 'review-forms', ADMIN_ID + '.json');
    let revocations = 0;
    const revoke = () => { revocations++; env.guild.ownerId = USER_ID; env.guild.administrators.delete(ADMIN_ID); };
    if (boundary === 'message') {
      const original = env.guild.channel.messages.fetch;
      env.guild.channel.messages.fetch = async input => {
        const result = await original(input); if (env.guild.authorityReads.length === 3) revoke(); return result;
      };
    } else {
      const original = fs.readFile; t.after(() => { fs.readFile = original; });
      fs.readFile = async (...args) => {
        const result = await original(...args);
        if (env.guild.authorityReads.length === 3 && args[0] === formPath) revoke();
        return result;
      };
    }
    await handle(env, reviewSubmission(env, idea, id));
    assert.equal(revocations, 1, 'The fixture must revoke access at the selected boundary on every platform.');
    assert.equal((await readIdea(env, idea.nonce)).reviewCount, 0);
  });
});

test('suggestion decisions reject privacy changes during their last original-message read', async t => {
  for (const action of ['review', 'vote']) await t.test(action, async () => {
    const env = await prepared(t); const idea = await publish(env);
    const id = action === 'review' ? await openReview(env, idea, 'planned') : null;
    const original = env.guild.channel.messages.fetch;
    env.guild.channel.messages.fetch = async input => {
      const result = await original(input);
      if (action === 'vote' || env.guild.authorityReads.length === 3) env.guild.roles.everyone.permissions = new PermissionsBitField();
      return result;
    };
    await handle(env, action === 'vote' ? cardAction(env, idea, 'up') : reviewSubmission(env, idea, id));
    const saved = await readIdea(env, idea.nonce);
    assert.equal(saved.reviewCount, 0); assert.deepEqual(saved.votes, {});
  });
});

test('a suggestion first POST rechecks privacy after its durable marker and can recover a definitely unsent attempt', async t => {
  const env = await prepared(t); const id = await openForm(env); const before = sends(env).length;
  const original = fs.rename; let hit = false;
  t.after(() => { fs.rename = original; });
  fs.rename = async (from, to) => {
    const result = await original(from, to);
    if (!hit && String(to) === path.join(env.dataDir, 'suggestions', 'items', id + '.json')) {
      const record = JSON.parse(await fs.readFile(to, 'utf8'));
      if (record.messageAttempted && !record.messageId) { hit = true; env.guild.roles.everyone.permissions = new PermissionsBitField(); }
    }
    return result;
  };
  await handle(env, submit(env, id)); assert.equal(hit, true);
  assert.equal(sends(env).length, before);
  assert.equal((await readIdea(env, id)).messageAttempted, false);
  env.guild.roles.everyone.permissions = new PermissionsBitField([P.ViewChannel, P.SendMessages, P.ReadMessageHistory]);
  await run(env); assert.equal(sends(env).length, before + 1);
});

test('a committed vote waits to render when privacy changes after its durable save and recovers the same vote', async t => {
  const env = await prepared(t); const idea = await publish(env); const before = edits(env).length;
  const original = fs.rename; let hit = false;
  t.after(() => { fs.rename = original; });
  fs.rename = async (from, to) => {
    const result = await original(from, to);
    if (!hit && String(to) === path.join(env.dataDir, 'suggestions', 'items', idea.nonce + '.json')) {
      const record = JSON.parse(await fs.readFile(to, 'utf8'));
      if (record.revision === 1 && record.renderedRevision === 0) { hit = true; env.guild.roles.everyone.permissions = new PermissionsBitField(); }
    }
    return result;
  };
  await handle(env, cardAction(env, idea, 'up')); assert.equal(hit, true);
  assert.equal(edits(env).length, before);
  const saved = await readIdea(env, idea.nonce); assert.equal(saved.votes[USER_ID].choice, 'up');
  env.guild.roles.everyone.permissions = new PermissionsBitField([P.ViewChannel, P.SendMessages, P.ReadMessageHistory]);
  await run(env); assert.deepEqual((await readIdea(env, idea.nonce)).votes, saved.votes);
  assert.equal((await readIdea(env, idea.nonce)).renderedRevision, saved.revision);
});

test('a lost saved-vote success reply is not overwritten by a generic failure', async t => {
  const env = await prepared(t); const idea = await publish(env);
  const event = cardAction(env, idea, 'up');
  event.editReply = async function (payload) {
    this.calls.push({ action: 'reply', payload });
    throw Object.assign(new Error('Lost success response'), { code: 'ECONNRESET' });
  };
  await handle(env, event);
  assert.equal((await readIdea(env, idea.nonce)).votes[USER_ID].choice, 'up');
  assert.equal(event.calls.filter(call => call.action === 'reply').length, 1);
  assert.match(responseText(event), /Your upvote was saved/);
});

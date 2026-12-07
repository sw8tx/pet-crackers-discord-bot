'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, MessageFlags,
  TextDisplayBuilder, createComponentBuilder } = require('../bot/node_modules/discord.js');
const { historyControlIds, historyAction, openCommunityHistory, handleCommunityHistoryInteraction } = require('../bot/community-history.cjs');

const GUILD = '100000000000000001';
const CHANNEL = '200000000000000001';
const BOT = '300000000000000001';
const USER = '400000000000000001';
const OTHER = '400000000000000002';
const SOURCE = '500000000000000001';
const TIME = Date.parse('2026-12-07T22:45:00Z');
const clone = value => JSON.parse(JSON.stringify(value));
const records = count => Array.from({ length: count }, (_, i) => (i + 1).toString(16).padStart(24, '0'));
const viewPath = env => path.join(env.dir, 'community-history', env.options.feature, USER + '.json');
const readView = env => fs.readFile(viewPath(env), 'utf8').then(JSON.parse);
function textOf(payload) {
  const walk = rows => (rows || []).map(row => (row.content || '') + '\n' + walk(row.components)).join('\n');
  return walk(payload.components);
}
function validateV2(payload) {
  assert.ok(Number(payload.flags) & MessageFlags.IsComponentsV2);
  assert.equal(payload.content, undefined); assert.equal(payload.embeds, undefined);
  assert.deepEqual(payload.allowedMentions.parse, []);
  assert.ok(textOf(payload).length < 4100);
  for (const component of payload.components) {
    createComponentBuilder(component).toJSON();
    assert.notEqual(component.type, ComponentType.Container);
  }
}
async function environment(t, changes = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-history-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const env = { dir, time: TIME, nextId: 600000000000000000n, lists: { active: records(12), archive: records(3) }, calls: [], messages: new Map() };
  env.binding = { guildId: GUILD, channelId: CHANNEL, botId: BOT, sourceMessageId: SOURCE, sourceIds: ['pc:giveaway:active'] };
  env.source = { id: SOURCE, guildId: GUILD, channelId: CHANNEL, author: { id: BOT, bot: true }, webhookId: null,
    flags: 0, components: [new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setCustomId(env.binding.sourceIds[0]).setLabel('Active Giveaways').setStyle(ButtonStyle.Secondary)).toJSON()] };
  env.options = { dataDir: dir, feature: 'giveaways', pageSize: 5, now: () => env.time,
    filters: [{ value: 'active', label: 'Active' }, { value: 'archive', label: 'Results', description: 'Completed records.' }],
    async bind() { env.ioGuard?.(); env.calls.push({ action: 'bind' }); return { ...env.binding, ignoredSecret: 'PRIVATE_BINDING_DATA' }; },
    async list({ filter, userId }) { env.ioGuard?.(); env.calls.push({ action: 'list', filter, userId }); return env.lists[filter]; },
    async render(page) {
      env.ioGuard?.(); env.calls.push({ action: 'render', page: page.page, ids: page.ids, userId: page.userId });
      return { flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] }, components: [
        new TextDisplayBuilder().setContent('## Saved records\n' + (page.ids.join('\n') || 'No saved records.')).toJSON(),
      ] };
    }, ...changes };
  return env;
}
function event(env, changes = {}) {
  const calls = [];
  const value = { id: (++env.nextId).toString(), guildId: GUILD, channelId: CHANNEL,
    client: { user: { id: BOT } }, user: { id: USER, bot: false }, customId: env.binding.sourceIds[0],
    message: clone(env.source), deferred: false, replied: false, ephemeral: null, calls,
    isButton: () => true, isStringSelectMenu: () => false,
    async deferReply(payload) {
      assert.equal(Number(payload.flags), MessageFlags.Ephemeral);
      calls.push({ action: 'deferReply', payload }); this.deferred = true; this.ephemeral = true;
    },
    async deferUpdate() { calls.push({ action: 'deferUpdate' }); this.deferred = true; },
    async editReply(payload) {
      assert.equal(this.deferred, true); validateV2(payload);
      assert.equal(Number(payload.flags) & MessageFlags.Ephemeral, 0);
      calls.push({ action: 'edit', payload });
      if (env.absentEditOnce) { env.absentEditOnce = false; throw new Error('PRIVATE_LOST_EDIT'); }
      let message = Number(this.message?.flags) & MessageFlags.Ephemeral ? env.messages.get(this.message.id) : this.replyMessage;
      if (!message) {
        message = { id: (++env.nextId).toString(), guildId: GUILD, channelId: CHANNEL, author: { id: BOT, bot: true },
          webhookId: null, flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2,
          interactionMetadata: { id: this.id, user: { id: this.user.id }, interactedMessageId: this.message.id } };
        env.messages.set(message.id, message);
      }
      message.components = clone(payload.components);
      this.replyMessage = message; this.replied = true;
      if (env.loseEditOnce) { env.loseEditOnce = false; throw new Error('PRIVATE_LOST_EDIT'); }
      return message;
    },
    async fetchReply() { calls.push({ action: 'fetchReply' }); if (!this.replyMessage) throw new Error('PRIVATE_NOT_FOUND'); return this.replyMessage; },
    async followUp(payload) {
      assert.ok(Number(payload.flags) & MessageFlags.Ephemeral); validateV2(payload);
      calls.push({ action: 'followUp', payload });
    },
    ...changes };
  return value;
}
async function opened(env, changes = {}) {
  const interaction = event(env, changes);
  assert.equal(await openCommunityHistory(interaction, env.options), true);
  assert.ok(interaction.replyMessage);
  return interaction;
}
function control(message, action) {
  const components = message.components.flatMap(row => row.components || []);
  return components.find(component => component.custom_id?.endsWith(':' + action))?.custom_id;
}
function navigation(env, source, action = 'next', changes = {}) {
  const message = source.replyMessage || source;
  return event(env, { message: clone(message), customId: control(message, action),
    isButton: () => action !== 'filter', isStringSelectMenu: () => action === 'filter', ...changes });
}
const navigate = (env, interaction) => handleCommunityHistoryInteraction(interaction, env.options);
const replies = event => event.calls.filter(call => ['edit', 'followUp'].includes(call.action)).map(call => textOf(call.payload)).join('\n');

test('real SDK private navigation is bounded, source-bound, and persists only small control metadata', async t => {
  const env = await environment(t); const open = event(env);
  env.ioGuard = () => assert.equal(open.deferred, true);
  assert.equal(await openCommunityHistory(open, env.options), true);
  assert.equal(open.calls[0].action, 'deferReply');
  assert.match(replies(open), /Page 1 of 3 · 12 results/);
  const view = await readView(env);
  assert.equal(view.messageId, open.replyMessage.id); assert.equal(view.userId, USER);
  assert.equal(view.sourceMessageId, SOURCE); assert.deepEqual(view.filters, ['active', 'archive']);
  assert.equal(view.expiresAt, TIME + 15 * 60_000);
  const serialized = JSON.stringify(view);
  assert.doesNotMatch(serialized, /PRIVATE_BINDING_DATA|records|payload|token|path/);
  assert.ok(serialized.length < 1500);
  assert.ok(open.replyMessage.components.flatMap(row => row.components || []).every(component => !component.custom_id || component.custom_id.length <= 100));
});

test('paging uses live bounded record IDs, clamps a shrinking list, and resets page when changing filters', async t => {
  const env = await environment(t); const open = await opened(env);
  const next = navigation(env, open); await navigate(env, next);
  assert.match(replies(next), /Page 2 of 3/);
  assert.deepEqual(env.calls.filter(call => call.action === 'render').at(-1).ids, records(12).slice(5, 10));
  const select = navigation(env, next, 'filter', { values: ['archive'] }); await navigate(env, select);
  assert.match(replies(select), /Page 1 of 1 · 3 results/);
  const buttons = select.replyMessage.components.flatMap(row => row.components || []).filter(item => item.type === ComponentType.Button);
  assert.equal(buttons[0].disabled, true); assert.equal(buttons[1].disabled, true);
  env.lists.archive = [];
  const refresh = navigation(env, select, 'refresh'); await navigate(env, refresh);
  assert.match(replies(refresh), /No saved records/); assert.match(replies(refresh), /Page 1 of 1 · 0 results/);
});

test('single-filter views omit the select and unknown or cross-feature routes are ignored', async t => {
  const env = await environment(t, { filters: [{ value: 'active', label: 'My records' }] });
  const open = await opened(env);
  assert.equal(control(open.replyMessage, 'filter'), undefined);
  const view = await readView(env);
  assert.equal(historyControlIds('giveaways', view.nonce, 'active', 0, false).length, 3);
  for (const id of ['pc:codes:history:' + view.nonce + ':active:0:next', 'pc:giveaway:history:invalid',
    'pc:giveaway:history:' + view.nonce + ':active:00:next', 'pc:giveaway:history:' + view.nonce + ':active:zzzz:next']) {
    const invalid = navigation(env, open, 'next', { customId: id });
    assert.equal(await navigate(env, invalid), false); assert.deepEqual(invalid.calls, []);
  }
});

test('another actor, guild, channel, bot, message or public source cannot edit a saved private view', async t => {
  const env = await environment(t); const open = await opened(env);
  const original = await readView(env);
  for (const changes of [{ user: { id: OTHER, bot: false } }, { guildId: '100000000000000002' },
    { channelId: '200000000000000002' }, { client: { user: { id: '300000000000000002' } } },
    { message: { ...clone(open.replyMessage), id: '599999999999999999' } },
    { message: { ...clone(open.replyMessage), flags: MessageFlags.IsComponentsV2 } },
    { message: { ...clone(open.replyMessage), webhookId: '700000000000000001' } },
    { message: { ...clone(open.replyMessage), author: { id: OTHER } } }]) {
    const invalid = navigation(env, open, 'next', changes);
    await navigate(env, invalid);
    assert.equal(invalid.calls.filter(call => call.action === 'edit').length, 0);
    assert.equal(invalid.calls[0].action, 'deferUpdate');
    assert.match(replies(invalid), /no longer matches/);
  }
  assert.deepEqual(await readView(env), original);
});

test('exact source controls reject injected components and unissued filter selections before reading records', async t => {
  const env = await environment(t); const open = await opened(env);
  const extra = clone(open.replyMessage);
  extra.components.push(new ActionRowBuilder().addComponents(new ButtonBuilder()
    .setCustomId('pc:evil:control').setLabel('Extra').setStyle(ButtonStyle.Secondary)).toJSON());
  const before = env.calls.filter(call => call.action === 'list').length;
  await navigate(env, navigation(env, open, 'next', { message: extra }));
  const invalidFilter = navigation(env, open, 'filter', { values: ['../../secrets'] });
  await navigate(env, invalidFilter);
  assert.equal(env.calls.filter(call => call.action === 'list').length, before);
  assert.equal(invalidFilter.calls.filter(call => call.action === 'edit').length, 0);
});

test('expired, superseded and corrupted views fail closed with private notices and retain stored data', async t => {
  const env = await environment(t); const old = await opened(env); const current = await opened(env);
  const superseded = navigation(env, old); await navigate(env, superseded);
  assert.match(replies(superseded), /no longer matches/);
  env.time += 15 * 60_000;
  const expired = navigation(env, current); await navigate(env, expired);
  assert.match(replies(expired), /has expired/); assert.equal(expired.calls.some(call => call.action === 'edit'), false);
  await fs.writeFile(viewPath(env), '{broken');
  const invalid = navigation(env, current); await navigate(env, invalid);
  assert.equal(invalid.calls.some(call => call.action === 'edit'), false);
  assert.equal(await fs.readFile(viewPath(env), 'utf8'), '{broken');
});

test('restart recovery reads the same actor-bound private view without a new public or private message', async t => {
  const env = await environment(t); const open = await opened(env);
  delete require.cache[require.resolve('../bot/community-history.cjs')];
  const restarted = require('../bot/community-history.cjs');
  const event = navigation(env, open);
  assert.equal(await restarted.handleCommunityHistoryInteraction(event, env.options), true);
  assert.equal(event.replyMessage.id, open.replyMessage.id);
  assert.equal(env.messages.size, 1);
  assert.match(replies(event), /Page 2 of 3/);
});

test('the bot’s own application-webhook reply supports navigation while foreign application IDs remain rejected', async t => {
  const env = await environment(t); const open = event(env);
  const originalEdit = open.editReply;
  open.editReply = async function (payload) {
    const message = await originalEdit.call(this, payload);
    message.webhookId = BOT; message.applicationId = BOT;
    return message;
  };
  await openCommunityHistory(open, env.options);
  assert.equal((await readView(env)).messageId, open.replyMessage.id);
  const next = navigation(env, open); await navigate(env, next);
  assert.match(replies(next), /Page 2 of 3/);
  const foreign = navigation(env, next, 'refresh', { message: { ...clone(next.replyMessage), applicationId: OTHER } });
  await navigate(env, foreign);
  assert.equal(foreign.calls.some(call => call.action === 'edit'), false);
  assert.match(replies(foreign), /no longer matches/);
});

test('lost initial edit responses reconcile by GET without another reply or edit', async t => {
  const env = await environment(t); env.loseEditOnce = true;
  const open = await opened(env);
  assert.deepEqual(open.calls.map(call => call.action), ['deferReply', 'edit', 'fetchReply']);
  assert.equal((await readView(env)).messageId, open.replyMessage.id);
  assert.equal(env.messages.size, 1);
});

test('an unsaved reply ID can recover only through exact original interaction metadata', async t => {
  const env = await environment(t); env.loseEditOnce = true;
  const open = await opened(env, { fetchReply: undefined });
  assert.equal((await readView(env)).messageId, null);
  for (const metadata of [{ ...open.replyMessage.interactionMetadata, user: { id: OTHER } },
    { ...open.replyMessage.interactionMetadata, id: '600000000000009999' },
    { ...open.replyMessage.interactionMetadata, interactedMessageId: '500000000000009999' }, null]) {
    const invalid = navigation(env, open, 'next', { message: { ...clone(open.replyMessage), interactionMetadata: metadata } });
    await navigate(env, invalid); assert.equal(invalid.calls.some(call => call.action === 'edit'), false);
    assert.equal((await readView(env)).messageId, null);
  }
  const next = navigation(env, open); await navigate(env, next);
  assert.equal((await readView(env)).messageId, open.replyMessage.id);
  assert.equal(env.messages.size, 1); assert.match(replies(next), /Page 2 of 3/);
});

test('a lost navigation edit does not skip two pages when the old Next control is pressed again', async t => {
  const env = await environment(t); const open = await opened(env);
  env.absentEditOnce = true;
  const first = navigation(env, open, 'next', { fetchReply: undefined });
  await navigate(env, first);
  assert.equal((await readView(env)).lastInteractionId, first.id);
  const again = navigation(env, open); await navigate(env, again);
  assert.match(replies(again), /Page 2 of 3/); assert.doesNotMatch(replies(again), /Page 3 of 3/);
  assert.equal(env.messages.size, 1);
});

test('duplicate interaction IDs do not edit the view again and stale controls encode an absolute source page', async t => {
  const env = await environment(t); const open = await opened(env);
  const first = navigation(env, open); const sourceSnapshot = clone(open.replyMessage);
  await navigate(env, first);
  const duplicate = navigation(env, sourceSnapshot, 'next', { id: first.id });
  await navigate(env, duplicate);
  assert.match(replies(duplicate), /already handled/);
  assert.equal(duplicate.calls.some(call => call.action === 'edit'), false);
  const olderUI = navigation(env, sourceSnapshot); await navigate(env, olderUI);
  assert.match(replies(olderUI), /Page 2 of 3/);
});

test('navigation reserves order before awaiting slow ACKs while all ACKs start immediately', async t => {
  const env = await environment(t); const open = await opened(env); const snapshot = clone(open.replyMessage);
  let release; const gate = new Promise(resolve => { release = resolve; });
  const first = navigation(env, snapshot, 'next', { async deferUpdate() {
    this.calls.push({ action: 'deferUpdate' }); await gate; this.deferred = true;
  } });
  const second = navigation(env, snapshot, 'refresh');
  const pending = navigate(env, first); const later = navigate(env, second);
  assert.equal(first.calls[0].action, 'deferUpdate'); assert.equal(second.calls[0].action, 'deferUpdate');
  release(); await Promise.all([pending, later]);
  assert.deepEqual(env.calls.filter(call => call.action === 'render').map(call => call.page), [0, 1, 0]);
  assert.match(replies(second), /Page 1 of 3/);
});

test('uncertain initial ACKs perform no view reads/writes, second replies or content rendering', async t => {
  const env = await environment(t);
  const fail = async function (payload) { this.calls.push({ action: 'failedAck', payload }); this.deferred = true; throw new Error('PRIVATE_ACK_ERROR'); };
  const open = event(env, { deferReply: fail });
  await openCommunityHistory(open, env.options);
  assert.equal(open.calls.length, 1); assert.deepEqual(env.calls, []);
  await assert.rejects(fs.stat(viewPath(env)), error => error.code === 'ENOENT');
  const ready = await opened(env); const before = env.calls.length;
  const next = navigation(env, ready, 'next', { deferUpdate: fail }); await navigate(env, next);
  assert.equal(next.calls.length, 1); assert.equal(env.calls.length, before);
});

test('known public deferrals and invalid initial source messages cannot expose a private browser', async t => {
  const env = await environment(t);
  const publicDeferred = event(env, { deferred: true, ephemeral: false });
  assert.equal(await openCommunityHistory(publicDeferred, env.options), false); assert.deepEqual(env.calls, []);
  const bad = event(env, { message: { ...clone(env.source), author: { id: OTHER } } });
  await openCommunityHistory(bad, env.options);
  assert.match(replies(bad), /no longer matches/); assert.equal(env.calls.some(call => call.action === 'list'), false);
});

test('record lists, render output and optional configuration are bounded and errors never echo raw data', async t => {
  for (const mode of ['duplicate', 'tooMany', 'badNonce', 'longText', 'extraControl', 'rawError', 'invalidConfig']) {
    const env = await environment(t);
    if (mode === 'duplicate') env.lists.active = [records(1)[0], records(1)[0]];
    if (mode === 'tooMany') env.lists.active = records(5001);
    if (mode === 'badNonce') env.lists.active = ['../../PRIVATE_RECORD'];
    if (mode === 'longText') env.options.render = async () => ({ components: [{ type: ComponentType.TextDisplay, content: 'x'.repeat(3990) }] });
    if (mode === 'extraControl') env.options.render = async () => ({ components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('PRIVATE_CONTROL').setLabel('Unsafe extra control').setStyle(ButtonStyle.Secondary)).toJSON()] });
    if (mode === 'rawError') env.options.list = async () => { throw new Error('PRIVATE_TOKEN_AND_PATH'); };
    if (mode === 'invalidConfig') env.options.filters[0].value = '../../PRIVATE_SCOPE';
    const open = event(env); await openCommunityHistory(open, env.options);
    assert.doesNotMatch(replies(open), /PRIVATE_|\.\.\//);
    assert.match(replies(open), /could not be loaded/);
    await assert.rejects(fs.stat(viewPath(env)), error => error.code === 'ENOENT');
  }
});

test('typed suggestion-review entities survive restart and bind one exact saved record without scans', async t => {
  const entity = { type: 'suggestion', id: records(1)[0] };
  const env = await environment(t, { feature: 'suggestion-reviews', entity });
  env.binding.entity = entity;
  const open = await opened(env);
  assert.deepEqual((await readView(env)).entity, entity);
  const action = historyAction('suggestion-reviews', navigation(env, open));
  assert.deepEqual(action.entity, entity);
  assert.ok(historyControlIds('suggestion-reviews', action.nonce, 'a'.repeat(16), 4999, true, entity)
    .every(id => id.length <= 100));
  delete require.cache[require.resolve('../bot/community-history.cjs')];
  const restarted = require('../bot/community-history.cjs');
  const next = navigation(env, open);
  await restarted.handleCommunityHistoryInteraction(next, env.options);
  assert.equal(next.replyMessage.id, open.replyMessage.id);
  assert.match(replies(next), /Page 2 of 3/);
});

test('forged scoped entity, actor or view nonce is rejected before any feature binding or record read', async t => {
  const entity = { type: 'suggestion', id: records(1)[0] };
  const env = await environment(t, { feature: 'suggestion-reviews', entity });
  env.binding.entity = entity;
  const open = await opened(env);
  const before = env.calls.length;
  const otherEntity = { type: 'suggestion', id: records(2)[1] };
  const changedEntity = navigation(env, open);
  changedEntity.customId = changedEntity.customId.replace(entity.id, otherEntity.id);
  await handleCommunityHistoryInteraction(changedEntity, { ...env.options, entity: otherEntity });
  assert.equal(env.calls.length, before);
  assert.match(replies(changedEntity), /no longer matches/);
  const otherActor = navigation(env, open, 'next', { user: { id: OTHER, bot: false } });
  await navigate(env, otherActor);
  assert.equal(env.calls.length, before);
  const changedView = navigation(env, open);
  const view = await readView(env);
  changedView.customId = changedView.customId.replace(view.nonce, 'f'.repeat(24));
  await navigate(env, changedView);
  assert.equal(env.calls.length, before);
  assert.deepEqual(await readView(env), view);
});

test('scoped views accept only suggestion-review entities and require bind to return the same identity', async t => {
  for (const entity of [null, { type: 'file', id: records(1)[0] }, { type: 'suggestion', id: '../../record' },
    { type: 'suggestion', id: records(1)[0], path: 'PRIVATE_PATH' }]) {
    const env = await environment(t, { feature: 'suggestion-reviews', entity });
    const open = event(env); await openCommunityHistory(open, env.options);
    assert.deepEqual(env.calls, []); assert.doesNotMatch(replies(open), /PRIVATE_PATH/);
  }
  const entity = { type: 'suggestion', id: records(1)[0] };
  const env = await environment(t, { feature: 'suggestion-reviews', entity });
  env.binding.entity = { ...entity, id: records(2)[1] };
  const open = event(env); await openCommunityHistory(open, env.options);
  assert.equal(env.calls.some(call => call.action === 'list'), false);
  assert.match(replies(open), /no longer matches/);
  assert.throws(() => historyControlIds('giveaways', records(1)[0], 'active', 0, true, entity));
});

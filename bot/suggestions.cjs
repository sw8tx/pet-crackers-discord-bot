'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { readEmojiIds } = require('./community-theme.cjs');
const { assertCurrentAdministrator } = require('./admin-authority.cjs');
const { historyAction, openCommunityHistory, handleCommunityHistoryInteraction } = require('./community-history.cjs');
const { ChannelType, MessageFlags, PermissionFlagsBits: P } = require('discord.js');
const {
  dataDirectory, readJson, writeJson, lock, problem, safeCode, snowflake, nonce, object, now,
  loadLayout, getPublicChannel, isOwnedMessage, findOwnedMessage, fetchOwnedMessage, ensurePublicPanel,
} = require('./community-core.cjs');
const {
  SUGGESTIONS_VERSION, SUGGESTION_IDS: IDS, SUGGESTION_LIMITS: LIMITS, SUGGESTION_STATUSES: STATUSES,
  SUGGESTION_REVIEW_LIMITS: REVIEW_LIMITS,
  buildSuggestionPanel, buildSuggestionModal, buildSuggestionCard, buildSuggestionHelp,
  buildSuggestionStatus, suggestionCardIds, buildSuggestionHistory, buildSuggestionReviewModal, buildSuggestionReviews,
} = require('./suggestion-content.cjs');

const PANEL_IDS = [IDS.submit, IDS.mine, IDS.help];
const FORM_TTL = 15 * 60 * 1000;
const COOLDOWN = 10 * 60 * 1000;
const MAX_UNRESOLVED = 3;
const MAX_IDEAS = 5000;
const MAX_VOTERS = 10000;
const MAX_RECORD_BYTES = 2 * 1024 * 1024;
const EXTRA_CODES = ['FORM_INVALID', 'FORM_EXPIRED', 'SUGGESTION_COOLDOWN', 'SUGGESTION_LIMIT',
  'ACTION_FORBIDDEN', 'VOTING_CLOSED', 'SUGGESTION_STORAGE_LIMIT', 'REVIEW_STALE', 'ADMIN_REQUIRED', 'ADMIN_STATE_UNCERTAIN', 'CHANNEL_STATE_UNCERTAIN'];
const statePath = dir => path.join(dir, 'suggestions.json');
const recordsPath = dir => path.join(dir, 'suggestions', 'items');
const stateLock = dir => dir + ':suggestions:state';
const ideaLock = (dir, id) => dir + ':suggestions:idea:' + id;
const formLock = (dir, id) => dir + ':suggestions:form:' + id;
const reviewFormLock = (dir, userId) => dir + ':suggestions:review-form:' + userId;
function recordPath(dir, id) {
  if (!nonce(id)) throw problem('STATE_INVALID');
  return path.join(recordsPath(dir), id + '.json');
}
function formPath(dir, userId) {
  if (!snowflake(userId)) throw problem('STATE_INVALID');
  return path.join(dir, 'suggestions', 'forms', userId + '.json');
}
function reviewFormPath(dir, userId) {
  if (!snowflake(userId)) throw problem('STATE_INVALID');
  return path.join(dir, 'suggestions', 'review-forms', userId + '.json');
}
function timestamp(value) { return Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000; }
function unresolved(idea) { return ['under_review', 'planned'].includes(idea.status) && !idea.unavailable; }
function validText(value, key) {
  return typeof value === 'string' && value.length <= LIMITS[key] && (key === 'benefit' || value.trim().length > 0);
}
function validateState(state) {
  if (!object(state) || state.schema !== 1 || !snowflake(state.guildId) || !snowflake(state.channelId) ||
      !object(state.ideas) || Object.keys(state.ideas).length > MAX_IDEAS ||
      (state.scanAfter !== null && !nonce(state.scanAfter))) throw problem('STATE_INVALID');
  for (const [id, entry] of Object.entries(state.ideas)) {
    if (!nonce(id) || !object(entry) || !snowflake(entry.authorId) || !timestamp(entry.createdAt)) throw problem('STATE_INVALID');
  }
  return state;
}
function validateIdea(idea, id, state) {
  if (!object(idea) || idea.schema !== 1 || !nonce(id) || idea.nonce !== id ||
      idea.guildId !== state.guildId || idea.channelId !== state.channelId ||
      !snowflake(idea.sourceMessageId) || !snowflake(idea.authorId) || !snowflake(idea.submitInteractionId) ||
      !timestamp(idea.createdAt) || !['title', 'idea', 'benefit'].every(key => validText(idea[key], key)) ||
      !Object.hasOwn(STATUSES, idea.status) || !object(idea.votes) || Object.keys(idea.votes).length > MAX_VOTERS ||
      (idea.messageId !== null && !snowflake(idea.messageId)) || typeof idea.messageAttempted !== 'boolean' ||
      (idea.messageId && !idea.messageAttempted) || typeof idea.unavailable !== 'boolean' ||
      (idea.unavailable && !idea.messageId) ||
      !Number.isSafeInteger(idea.revision) || idea.revision < 0 ||
      (idea.renderedRevision !== null && (!Number.isSafeInteger(idea.renderedRevision) || idea.renderedRevision < 0 || idea.renderedRevision > idea.revision)) ||
      (idea.uiVersion !== null && (typeof idea.uiVersion !== 'string' || !/^[a-z0-9-]{1,80}$/.test(idea.uiVersion))) ||
      (idea.statusBy !== null && !snowflake(idea.statusBy)) || (idea.statusAt !== null && !timestamp(idea.statusAt)) ||
      (idea.statusInteractionId !== null && !snowflake(idea.statusInteractionId)) ||
      ((idea.statusBy === null) !== (idea.statusAt === null)) ||
      ((idea.statusBy === null) !== (idea.statusInteractionId === null))) throw problem('STATE_INVALID');
  const metadata = state.ideas[id];
  if (metadata && (metadata.authorId !== idea.authorId || metadata.createdAt !== idea.createdAt)) throw problem('STATE_INVALID');
  for (const [userId, vote] of Object.entries(idea.votes)) {
    if (!snowflake(userId) || !object(vote) || !['up', 'down', null].includes(vote.choice) ||
        !snowflake(vote.interactionId) || !timestamp(vote.updatedAt)) throw problem('STATE_INVALID');
  }
  if (Object.hasOwn(idea, 'reviews') || Object.hasOwn(idea, 'reviewCount')) {
    if (!Array.isArray(idea.reviews) || !Number.isSafeInteger(idea.reviewCount) || idea.reviewCount < 0 ||
        idea.reviews.length !== Math.min(idea.reviewCount, REVIEW_LIMITS.retained)) throw problem('STATE_INVALID');
    const forms = new Set();
    let previous;
    for (const review of idea.reviews) {
      if (!object(review) || !nonce(review.formNonce) || forms.has(review.formNonce) ||
          !Object.hasOwn(STATUSES, review.fromStatus) || !Object.hasOwn(STATUSES, review.status) ||
          !snowflake(review.by) || !snowflake(review.interactionId) || !timestamp(review.at) ||
          typeof review.reason !== 'string' || !review.reason.trim() || review.reason.length > REVIEW_LIMITS.reason ||
          (previous && (review.fromStatus !== previous.status || BigInt(review.interactionId) <= BigInt(previous.interactionId)))) throw problem('STATE_INVALID');
      forms.add(review.formNonce); previous = review;
    }
    if (previous && (previous.status !== idea.status || previous.by !== idea.statusBy || previous.at !== idea.statusAt ||
        previous.interactionId !== idea.statusInteractionId)) throw problem('STATE_INVALID');
  }
  return idea;
}
function validateForm(form, userId) {
  if (!object(form) || form.schema !== 1 || form.userId !== userId || !snowflake(userId) ||
      !snowflake(form.guildId) || !snowflake(form.channelId) || !snowflake(form.sourceMessageId) ||
      !nonce(form.nonce) || !timestamp(form.expiresAt) || (form.usedAt !== null && !timestamp(form.usedAt))) throw problem('STATE_INVALID');
  return form;
}
async function bound(client, dir, allowMissing = false) {
  const context = await loadLayout(client, dir);
  if (!snowflake(context.layout.channelIds.suggestions)) throw problem('LAYOUT_PENDING');
  const raw = await readJson(statePath(dir), 1024 * 1024);
  const state = raw === null ? null : validateState(raw);
  if (!state && !allowMissing) throw problem('LAYOUT_PENDING');
  if (state && (state.guildId !== context.guild.id || state.channelId !== context.layout.channelIds.suggestions)) {
    throw problem('GUILD_BINDING_CONFLICT');
  }
  return { ...context, state };
}
async function loadIdea(dir, id, state) {
  const value = await readJson(recordPath(dir, id), MAX_RECORD_BYTES);
  if (!value) throw problem('STATE_INVALID');
  return validateIdea(value, id, state);
}
async function saveIdea(dir, idea) { await writeJson(recordPath(dir, idea.nonce), idea); }
async function recordNames(dir) {
  let entries;
  try { entries = await fs.readdir(recordsPath(dir), { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const names = entries.filter(entry => entry.isFile() && /^[a-f0-9]{24}\.json$/.test(entry.name)).map(entry => entry.name.slice(0, -5));
  if (names.length > MAX_IDEAS) throw problem('SUGGESTION_STORAGE_LIMIT');
  return names;
}
// The record is durable before the index is updated. Recover that narrow crash
// window locally, before deciding quotas or posting anything to Discord.
async function reconcileRecords(dir, state) {
  let changed = false;
  for (const id of await recordNames(dir)) {
    if (Object.hasOwn(state.ideas, id)) continue;
    const idea = await loadIdea(dir, id, state);
    if (Object.keys(state.ideas).length >= MAX_IDEAS) throw problem('SUGGESTION_STORAGE_LIMIT');
    state.ideas[id] = { authorId: idea.authorId, createdAt: idea.createdAt };
    changed = true;
  }
  return changed;
}
async function initialize(client, dir) {
  return lock(stateLock(dir), async () => {
    let { state, guild, layout } = await bound(client, dir, true);
    if (!state) {
      // Never use a missing index as permission to discard existing records.
      if ((await recordNames(dir)).length) throw problem('STATE_INVALID');
      state = { schema: 1, guildId: guild.id, channelId: layout.channelIds.suggestions, ideas: {}, scanAfter: null };
      await writeJson(statePath(dir), state);
    } else if (await reconcileRecords(dir, state)) await writeJson(statePath(dir), state);
    return state;
  });
}
async function panelBinding(client, dir) {
  const { state, guild, botId } = await bound(client, dir);
  const panel = await readJson(path.join(dir, 'suggestions-panel.json'), 32768);
  if (!panel || panel.schema !== 1 || panel.guildId !== state.guildId || panel.channelId !== state.channelId ||
      !snowflake(panel.messageId)) throw problem('FORM_INVALID');
  return { state, guild, botId, panel };
}
async function panelSource(dir, interaction) {
  const { state, guild, botId, panel } = await panelBinding(interaction.client, dir);
  if (panel.messageId !== interaction.message?.id ||
      state.guildId !== interaction.guildId || state.channelId !== interaction.channelId ||
      !isOwnedMessage(interaction.message, botId, PANEL_IDS)) throw problem('FORM_INVALID');
  return { state, guild, botId, panel };
}
function assertSurface(surface, binding, botId) {
  const { channel, guild, me } = surface;
  if (guild.id !== binding.guildId || channel.guildId !== binding.guildId || channel.id !== binding.channelId ||
      surface.botId !== botId) throw problem('GUILD_BINDING_CONFLICT');
  // Fresh REST provides the source; subsequent gateway replacement/removal
  // can invalidate that source but cannot authorize a different one.
  if (typeof guild.channels?.cache?.get !== 'function' || guild.channels.cache.get(binding.channelId) !== channel) {
    throw problem('CHANNEL_STATE_UNCERTAIN');
  }
  if (![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) throw problem('CHANNEL_TYPE_CONFLICT');
  if (guild.available === false || channel.viewable === false || (BigInt(channel.flags?.bitfield || 0) & (1n << 17n)) ||
      channel.permissionsFor(guild.roles.everyone)?.has(P.ViewChannel) !== true) throw problem('PRIVATE_CHANNEL_CONFLICT');
  if (![P.ViewChannel, P.SendMessages, P.ReadMessageHistory].every(bit => channel.permissionsFor(me)?.has(bit) === true)) {
    throw problem('MISSING_PERMISSIONS');
  }
}
async function freshSurface(client, dir, binding, botId) {
  const surface = await getPublicChannel(client, dir, 'suggestions');
  assertSurface(surface, binding, botId);
  return surface;
}
async function answer(interaction, text, idea) {
  const payload = buildSuggestionStatus({ text, idea });
  if (interaction.deferred) {
    payload.flags = MessageFlags.IsComponentsV2;
    await interaction.editReply(payload);
  } else await interaction.reply(payload);
}
async function editPrivate(interaction, payload) {
  payload.flags = MessageFlags.IsComponentsV2;
  await interaction.editReply(payload);
}
async function openForm(dir, interaction, options) {
  let form;
  await lock(formLock(dir, interaction.user.id), async () => {
    const { state } = await panelSource(dir, interaction);
    form = { schema: 1, nonce: crypto.randomBytes(12).toString('hex'), userId: interaction.user.id,
      guildId: state.guildId, channelId: state.channelId, sourceMessageId: interaction.message.id,
      expiresAt: now(options) + FORM_TTL, usedAt: null };
    await writeJson(formPath(dir, interaction.user.id), form);
  });
  // Return the local-only binding so the caller can track the initial modal
  // acknowledgement independently from failures while preparing this form.
  return form;
}
function submittedValues(interaction) {
  const values = {};
  for (const key of Object.keys(LIMITS)) {
    let value;
    try { value = interaction.fields.getTextInputValue(key); }
    catch { throw problem('FORM_INVALID'); }
    if (!validText(value, key)) throw problem('FORM_INVALID');
    values[key] = value.replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '').trim();
    if (!validText(values[key], key)) throw problem('FORM_INVALID');
  }
  return values;
}
async function submitForm(dir, interaction, id, options) {
  const values = submittedValues(interaction);
  const context = await getPublicChannel(interaction.client, dir, 'suggestions');
  await fetchOwnedMessage(context.channel, interaction.message.id, context.botId, PANEL_IDS);
  const surface = await freshSurface(interaction.client, dir, interaction, context.botId);
  const idea = await lock(formLock(dir, interaction.user.id), () => lock(stateLock(dir), async () => {
    const { state } = await panelSource(dir, interaction);
    const raw = await readJson(formPath(dir, interaction.user.id), 4096);
    if (!raw) throw problem('FORM_INVALID');
    const form = validateForm(raw, interaction.user.id);
    if (form.nonce !== id || form.usedAt !== null || form.guildId !== state.guildId || form.channelId !== state.channelId ||
        form.sourceMessageId !== interaction.message.id) throw problem('FORM_INVALID');
    if (form.expiresAt <= now(options)) throw problem('FORM_EXPIRED');
    await reconcileRecords(dir, state);
    let record;
    if (Object.hasOwn(state.ideas, id)) {
      // A retry can finish an interrupted local commit, never create another idea.
      record = await loadIdea(dir, id, state);
      if (record.authorId !== interaction.user.id || record.sourceMessageId !== form.sourceMessageId) throw problem('FORM_INVALID');
    } else {
      if (Object.keys(state.ideas).length >= MAX_IDEAS) throw problem('SUGGESTION_STORAGE_LIMIT');
      const mine = Object.entries(state.ideas).filter(([, entry]) => entry.authorId === interaction.user.id);
      if (mine.some(([, entry]) => entry.createdAt + COOLDOWN > now(options))) throw problem('SUGGESTION_COOLDOWN');
      let active = 0;
      for (const [ideaId] of mine) {
        if (unresolved(await loadIdea(dir, ideaId, state))) active++;
        if (active >= MAX_UNRESOLVED) throw problem('SUGGESTION_LIMIT');
      }
      record = { schema: 1, nonce: id, guildId: state.guildId, channelId: state.channelId,
        sourceMessageId: form.sourceMessageId, authorId: interaction.user.id, submitInteractionId: interaction.id,
        createdAt: now(options), ...values, status: 'under_review', statusBy: null, statusAt: null,
        statusInteractionId: null, reviews: [], reviewCount: 0, votes: {}, messageId: null, messageAttempted: false, unavailable: false,
        revision: 0, renderedRevision: null, uiVersion: null };
      validateIdea(record, id, state);
      if (form.expiresAt <= now(options)) throw problem('FORM_EXPIRED');
      assertSurface(surface, state, context.botId);
      await saveIdea(dir, record);
      state.ideas[id] = { authorId: record.authorId, createdAt: record.createdAt };
    }
    await writeJson(statePath(dir), state);
    form.usedAt = now(options);
    await writeJson(formPath(dir, interaction.user.id), form);
    return record;
  }));
  try {
    const posted = await resumeIdea(dir, interaction.client, idea.nonce);
    await answer(interaction, posted.unavailable ? 'Your saved suggestion’s original message is no longer available.'
      : 'Your suggestion is now public. Thank you for helping shape Pet Crackers!', posted).catch(() => {});
  } catch {
    await answer(interaction, 'Your suggestion was saved. Publishing is still being checked; use My Suggestions to follow it. Please do not submit it again.').catch(() => {});
  }
}
function needsRender(idea) {
  return !idea.unavailable && (!idea.messageId || idea.renderedRevision !== idea.revision || idea.uiVersion !== SUGGESTIONS_VERSION);
}
async function markUnavailable(dir, idea, error) {
  if (error?.code === 'MESSAGE_UNAVAILABLE' && idea.messageId) {
    idea.unavailable = true;
    await saveIdea(dir, idea);
  }
  throw error;
}
async function renderExisting(dir, client, idea, message, botId) {
  await freshSurface(client, dir, idea, botId);
  if (message?.id !== idea.messageId || !isOwnedMessage(message, botId, suggestionCardIds(idea.nonce))) throw problem('MESSAGE_CONFLICT');
  const updated = await message.edit(buildSuggestionCard({ idea }));
  if (!isOwnedMessage(updated, botId, suggestionCardIds(idea.nonce)) || updated.id !== idea.messageId) throw problem('MESSAGE_CONFLICT');
  idea.renderedRevision = idea.revision;
  idea.uiVersion = SUGGESTIONS_VERSION;
  await saveIdea(dir, idea);
}
async function resumeIdea(dir, client, id) {
  return lock(ideaLock(dir, id), async () => {
    const { state } = await bound(client, dir);
    if (!Object.hasOwn(state.ideas, id)) throw problem('STATE_INVALID');
    const idea = await loadIdea(dir, id, state);
    if (idea.unavailable) return idea;
    const { channel, botId } = await freshSurface(client, dir, idea, client.user.id);
    const expected = suggestionCardIds(id);
    let message;
    try {
      message = idea.messageId ? await fetchOwnedMessage(channel, idea.messageId, botId, expected)
        : idea.messageAttempted ? await findOwnedMessage(channel, botId, expected) : null;
    } catch (error) { return markUnavailable(dir, idea, error); }
    if (message && !idea.messageId) {
      idea.messageId = message.id;
      idea.messageAttempted = true;
      await saveIdea(dir, idea);
    }
    if (!message) {
      if (idea.messageAttempted) throw problem('MESSAGE_CREATE_UNCERTAIN');
      idea.messageAttempted = true;
      await saveIdea(dir, idea);
      let sendStarted = false;
      try {
        const fresh = await freshSurface(client, dir, idea, botId);
        sendStarted = true;
        message = await fresh.channel.send({ ...buildSuggestionCard({ idea }), nonce: id, enforceNonce: true });
      }
      catch (error) {
        if (!sendStarted || [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(error?.status)) {
          idea.messageAttempted = false;
          await saveIdea(dir, idea);
        }
        throw error;
      }
      if (!isOwnedMessage(message, botId, expected)) throw problem('MESSAGE_CONFLICT');
      idea.messageId = message.id;
      idea.renderedRevision = idea.revision;
      idea.uiVersion = SUGGESTIONS_VERSION;
      await saveIdea(dir, idea);
    } else if (needsRender(idea)) await renderExisting(dir, client, idea, message, botId);
    return idea;
  });
}
function assertIdeaSource(idea, interaction) {
  if (idea.unavailable) throw problem('MESSAGE_UNAVAILABLE');
  if (!idea.messageId || idea.messageId !== interaction.message?.id || idea.guildId !== interaction.guildId ||
      idea.channelId !== interaction.channelId ||
      !isOwnedMessage(interaction.message, interaction.client.user.id, suggestionCardIds(idea.nonce))) throw problem('FORM_INVALID');
}
function staff(interaction, guild) {
  return interaction.user.id === guild.ownerId || !!interaction.memberPermissions?.has(P.Administrator);
}
function reviewChoice(interaction) {
  if (interaction.values?.length !== 1 || !Object.hasOwn(STATUSES, interaction.values[0])) throw problem('FORM_INVALID');
  return interaction.values[0];
}
function validateReviewForm(form, interaction, ideaId, formId, options) {
  if (!object(form) || form.schema !== 1 || form.nonce !== formId || !nonce(form.nonce) || form.ideaNonce !== ideaId ||
      form.userId !== interaction.user.id || form.guildId !== interaction.guildId || form.channelId !== interaction.channelId ||
      form.sourceMessageId !== interaction.message?.id || !snowflake(form.openedInteractionId) ||
      !Object.hasOwn(STATUSES, form.fromStatus) || !Object.hasOwn(STATUSES, form.status) ||
      (form.baseStatusInteractionId !== null && !snowflake(form.baseStatusInteractionId)) ||
      !timestamp(form.expiresAt) || (form.usedAt !== null && !timestamp(form.usedAt))) throw problem('FORM_INVALID');
  if (form.expiresAt <= now(options)) throw problem('FORM_EXPIRED');
  return form;
}
async function openReviewForm(dir, interaction, ideaId, options) {
  const status = reviewChoice(interaction);
  return lock(reviewFormLock(dir, interaction.user.id), async () => {
    const { state, guild } = await bound(interaction.client, dir);
    if (!staff(interaction, guild)) throw problem('ACTION_FORBIDDEN');
    if (!Object.hasOwn(state.ideas, ideaId)) throw problem('FORM_INVALID');
    const idea = await loadIdea(dir, ideaId, state);
    assertIdeaSource(idea, interaction);
    const form = { schema: 1, nonce: crypto.randomBytes(12).toString('hex'), ideaNonce: ideaId,
      userId: interaction.user.id, guildId: idea.guildId, channelId: idea.channelId, sourceMessageId: idea.messageId,
      openedInteractionId: interaction.id, fromStatus: idea.status, status,
      baseStatusInteractionId: idea.statusInteractionId, expiresAt: now(options) + FORM_TTL, usedAt: null };
    await writeJson(reviewFormPath(dir, interaction.user.id), form);
    return form;
  });
}
function submittedReviewReason(interaction) {
  let value;
  try { value = interaction.fields.getTextInputValue('reason'); } catch { throw problem('FORM_INVALID'); }
  if (typeof value !== 'string' || value.length > REVIEW_LIMITS.reason) throw problem('FORM_INVALID');
  value = value.replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '').trim();
  if (!value) throw problem('FORM_INVALID');
  return value;
}
function assertReviewPredecessor(form, idea, interaction) {
  if (form.usedAt !== null) throw problem('FORM_INVALID');
  if (BigInt(interaction.id) <= BigInt(form.openedInteractionId) ||
      (idea.statusInteractionId && BigInt(interaction.id) <= BigInt(idea.statusInteractionId)) ||
      form.baseStatusInteractionId !== idea.statusInteractionId || form.fromStatus !== idea.status) throw problem('REVIEW_STALE');
}
async function submitReview(dir, interaction, ideaId, formId, options, acknowledgement) {
  return lock(ideaLock(dir, ideaId), async () => {
    // Reserve this card's place before awaiting the ACK. A later fast ACK
    // cannot make a newer decision overtake the first submitted review.
    const ack = await acknowledgement; if (!ack.ok) throw ack.error;
    const reason = submittedReviewReason(interaction);
    const { state, guild } = await bound(interaction.client, dir);
    if (!Object.hasOwn(state.ideas, ideaId)) throw problem('FORM_INVALID');
    const idea = await loadIdea(dir, ideaId, state);
    assertIdeaSource(idea, interaction);
    const form = await lock(reviewFormLock(dir, interaction.user.id), async () =>
      validateReviewForm(await readJson(reviewFormPath(dir, interaction.user.id), 8192), interaction, ideaId, formId, options));
    const alreadySaved = (idea.reviews || []).some(review => review.formNonce === formId);
    if (!alreadySaved) {
      if (!staff(interaction, guild)) throw problem('ACTION_FORBIDDEN');
      assertReviewPredecessor(form, idea, interaction);
    }
    const { channel, botId } = await getPublicChannel(interaction.client, dir, 'suggestions');
    let message;
    try { message = await fetchOwnedMessage(channel, idea.messageId, botId, suggestionCardIds(ideaId)); }
    catch (error) { return markUnavailable(dir, idea, error); }
    if (!alreadySaved) {
      const authority = await assertCurrentAdministrator(guild, interaction.user.id);
      // Current administrator authority does not prove that the earlier
      // public source survived the member-read wait. Recheck it before the
      // local commit and preserve manual deletion without a new decision.
      const currentSource = await getPublicChannel(interaction.client, dir, 'suggestions');
      try { message = await fetchOwnedMessage(currentSource.channel, idea.messageId, botId, suggestionCardIds(ideaId)); }
      catch (error) { return markUnavailable(dir, idea, error); }
      const surface = await freshSurface(interaction.client, dir, idea, botId);
      await lock(reviewFormLock(dir, interaction.user.id), async () => {
        // Opening a new form supersedes an older one. Recheck after remote
        // reads without holding the form queue behind Discord's latency.
        const current = validateReviewForm(await readJson(reviewFormPath(dir, interaction.user.id), 8192),
          interaction, ideaId, formId, options);
        if (JSON.stringify(current) !== JSON.stringify(form)) throw problem('FORM_INVALID');
        assertReviewPredecessor(current, idea, interaction);
        if ((idea.reviewCount || 0) >= Number.MAX_SAFE_INTEGER) throw problem('SUGGESTION_STORAGE_LIMIT');
        const at = now(options);
        const review = { formNonce: formId, fromStatus: idea.status, status: form.status,
          by: interaction.user.id, at, interactionId: interaction.id, reason };
        idea.status = review.status; idea.statusBy = review.by; idea.statusAt = at; idea.statusInteractionId = interaction.id;
        idea.reviews = [...(idea.reviews || []), review].slice(-REVIEW_LIMITS.retained);
        idea.reviewCount = (idea.reviewCount || 0) + 1; idea.revision++;
        validateIdea(idea, ideaId, state);
        assertSurface(surface, idea, botId);
        authority.assertCurrent();
        await saveIdea(dir, idea);
        // The committed record is the durable replay guard. A form-file
        // write failure after that commit must not duplicate the decision.
        current.usedAt = at;
        await writeJson(reviewFormPath(dir, interaction.user.id), current).catch(() => {});
      });
    }
    const response = alreadySaved ? 'That review was already saved. The current status is ' + STATUSES[idea.status].label + '.'
      : 'Your public review was saved. Status: ' + STATUSES[idea.status].label + '.';
    if (needsRender(idea)) {
      try { await renderExisting(dir, interaction.client, idea, message, botId); }
      catch { await answer(interaction, response + ' The public card is still refreshing.', idea).catch(() => {}); return; }
    }
    await answer(interaction, response, idea).catch(() => {});
  });
}
async function changeIdea(dir, interaction, id, action, options, acknowledgement) {
  return lock(ideaLock(dir, id), async () => {
    // Reserve mutation order when events arrive, while every interaction starts
    // its private acknowledgement immediately. Slow ACK responses must not
    // reorder two successive clicks on the same vote button.
    if (acknowledgement) {
      const result = await acknowledgement;
      if (!result.ok) throw result.error;
    }
    const { state } = await bound(interaction.client, dir);
    if (!Object.hasOwn(state.ideas, id)) throw problem('FORM_INVALID');
    const idea = await loadIdea(dir, id, state);
    assertIdeaSource(idea, interaction);
    if (!['up', 'down'].includes(action)) throw problem('FORM_INVALID');
    if (!unresolved(idea)) throw problem('VOTING_CLOSED');
    const { channel, botId } = await getPublicChannel(interaction.client, dir, 'suggestions');
    let message;
    try { message = await fetchOwnedMessage(channel, idea.messageId, botId, suggestionCardIds(id)); }
    catch (error) { return markUnavailable(dir, idea, error); }
    await freshSurface(interaction.client, dir, idea, botId);
    let response;
    const previous = idea.votes[interaction.user.id];
    if (previous && BigInt(interaction.id) <= BigInt(previous.interactionId)) {
      response = 'That vote action was already handled. Your saved vote has not changed.';
    } else {
      if (!previous && Object.keys(idea.votes).length >= MAX_VOTERS) throw problem('SUGGESTION_STORAGE_LIMIT');
      const choice = previous?.choice === action ? null : action;
      idea.votes[interaction.user.id] = { choice, interactionId: interaction.id, updatedAt: now(options) };
      idea.revision++;
      await saveIdea(dir, idea);
      response = choice === null ? 'Your vote was removed.' : choice === 'up' ? 'Your upvote was saved.' : 'Your downvote was saved.';
    }
    if (needsRender(idea)) {
      try { await renderExisting(dir, interaction.client, idea, message, botId); }
      catch {
        await answer(interaction, response + ' The public card is still refreshing.', idea).catch(() => {});
        return;
      }
    }
    await answer(interaction, response, idea).catch(() => {});
  });
}
function suggestionHistory(interaction, options) {
  const dir = dataDirectory(options);
  return { ...options, dataDir: dir, feature: 'suggestions', pageSize: 5, initialFilter: 'mine',
    filters: [{ value: 'mine', label: 'My Suggestions' }],
    async bind() {
      const context = await panelBinding(interaction.client, dir);
      return { guildId: context.state.guildId, channelId: context.state.channelId, botId: context.botId,
        sourceMessageId: context.panel.messageId, sourceIds: PANEL_IDS, context };
    },
    async list({ userId, binding }) {
      return Object.entries(binding.context.state.ideas).filter(([, metadata]) => metadata.authorId === userId)
        .sort((a, b) => b[1].createdAt - a[1].createdAt || b[0].localeCompare(a[0])).map(([id]) => id);
    },
    async render({ ids, userId, binding }) {
      const { state, guild } = binding.context;
      const { channel, botId } = await getPublicChannel(interaction.client, dir, 'suggestions');
      const ideas = [];
      for (const id of ids) {
        const idea = await loadIdea(dir, id, state);
        if (idea.authorId !== userId) throw problem('FORM_INVALID');
        let historyAvailability = idea.unavailable ? 'unavailable' : idea.messageId ? 'visible' : 'pending';
        if (historyAvailability === 'visible') {
          try { await fetchOwnedMessage(channel, idea.messageId, botId, suggestionCardIds(id)); }
          catch (error) { if (error?.code === 'MESSAGE_UNAVAILABLE') historyAvailability = 'unavailable'; else throw error; }
        }
        ideas.push({ ...idea, historyAvailability });
      }
      return buildSuggestionHistory({ ideas, emojiIds: await readEmojiIds(dir, guild) });
    } };
}
function suggestionReviewHistory(interaction, options, ideaId) {
  const dir = dataDirectory(options);
  const entity = { type: 'suggestion', id: ideaId };
  return { ...options, dataDir: dir, feature: 'suggestion-reviews', entity, pageSize: 5, initialFilter: 'reviews',
    filters: [{ value: 'reviews', label: 'Saved Reviews' }],
    async bind() {
      const { state, guild, botId } = await bound(interaction.client, dir);
      if (!Object.hasOwn(state.ideas, ideaId)) throw problem('FORM_INVALID');
      const idea = await loadIdea(dir, ideaId, state);
      if (!snowflake(idea.messageId)) throw problem('FORM_INVALID');
      return { guildId: idea.guildId, channelId: idea.channelId, botId, entity,
        sourceMessageId: idea.messageId, sourceIds: suggestionCardIds(ideaId), context: { idea, guild } };
    },
    async list({ binding }) { return [...(binding.context.idea.reviews || [])].reverse().map(review => review.formNonce); },
    async render({ ids, binding }) {
      const { idea, guild } = binding.context;
      const { channel, botId } = await getPublicChannel(interaction.client, dir, 'suggestions');
      let unavailable = idea.unavailable;
      if (!unavailable) {
        try { await fetchOwnedMessage(channel, idea.messageId, botId, suggestionCardIds(ideaId)); }
        catch (error) { if (error?.code === 'MESSAGE_UNAVAILABLE') unavailable = true; else throw error; }
      }
      const emojiIds = await readEmojiIds(dir, guild);
      if (unavailable) return buildSuggestionReviews({ unavailable: true, emojiIds });
      const indexed = new Map((idea.reviews || []).map(review => [review.formNonce, review]));
      const reviews = ids.map(id => indexed.get(id));
      if (reviews.some(review => !review)) throw problem('STATE_INVALID');
      return buildSuggestionReviews({ idea, reviews, emojiIds });
    } };
}
async function scanPending(dir, client) {
  const state = await lock(stateLock(dir), async () => {
    const { state: current } = await bound(client, dir);
    if (await reconcileRecords(dir, current)) await writeJson(statePath(dir), current);
    return current;
  });
  const ids = Object.keys(state.ideas).sort();
  const remaining = ids.filter(id => !state.scanAfter || id > state.scanAfter).slice(0, 50);
  let last = null;
  let attempts = 0;
  let code;
  for (const id of remaining) {
    last = id;
    try {
      const idea = await loadIdea(dir, id, state);
      if (needsRender(idea)) { attempts++; await resumeIdea(dir, client, id); }
    } catch (error) {
      // A manually removed card stays removed. Other failures remain visible in
      // the status file and are retried on a later bounded pass.
      if (error?.code !== 'MESSAGE_UNAVAILABLE') code = safeCode(error, EXTRA_CODES);
    }
    if (attempts >= 5) break;
  }
  await lock(stateLock(dir), async () => {
    const { state: current } = await bound(client, dir);
    current.scanAfter = last && last !== ids.at(-1) ? last : null;
    await writeJson(statePath(dir), current);
  });
  return { updated: attempts > 0, ...(code ? { code } : {}) };
}
async function provisionSuggestions(client, options = {}) {
  const result = { status: 'pending', version: SUGGESTIONS_VERSION, guildId: null, channelId: null,
    messageId: null, created: false, updated: false };
  let dir;
  try {
    dir = dataDirectory(options);
    const state = await initialize(client, dir);
    result.guildId = state.guildId;
    result.channelId = state.channelId;
    const themeContext = await loadLayout(client, dir);
    const emojiIds = await readEmojiIds(dir, themeContext.guild);
    try {
      Object.assign(result, await ensurePublicPanel(client, { ...options, dataDir: dir,
        feature: 'suggestions-panel', channelKey: 'suggestions', version: SUGGESTIONS_VERSION,
        payload: buildSuggestionPanel({ emojiIds }), expectedIds: PANEL_IDS }));
    } catch (error) { result.code = safeCode(error, EXTRA_CODES); }
    const recovery = await scanPending(dir, client);
    result.updated ||= recovery.updated;
    if (recovery.code) result.code = recovery.code;
    result.status = result.code ? 'pending' : 'complete';
  } catch (error) { result.status = 'pending'; result.code = safeCode(error, EXTRA_CODES); }
  finally {
    if (dir) await writeJson(path.join(dir, 'suggestions-status.json'), { ...result, updatedAt: new Date().toISOString() }).catch(() => {});
  }
  return result;
}
function route(interaction) {
  const id = interaction?.customId;
  if (typeof id !== 'string') return null;
  if (interaction.isButton?.() && PANEL_IDS.includes(id)) return { action: id, panel: true };
  if (interaction.isModalSubmit?.() && id.startsWith(IDS.reviewFormPrefix)) {
    const parts = id.slice(IDS.reviewFormPrefix.length).split(':');
    if (parts.length === 2 && parts.every(nonce)) return { action: 'reviewForm', id: parts[0], formId: parts[1], panel: false };
    return null;
  }
  for (const [action, prefix, type] of [
    ['form', IDS.formPrefix, 'isModalSubmit'], ['up', IDS.upPrefix, 'isButton'],
    ['down', IDS.downPrefix, 'isButton'], ['status', IDS.statusPrefix, 'isStringSelectMenu'],
  ]) if (interaction[type]?.() && id.startsWith(prefix) && nonce(id.slice(prefix.length))) {
    return { action, id: id.slice(prefix.length), panel: action === 'form' };
  }
  return null;
}
async function handleSuggestionInteraction(interaction, options = {}) {
  const reviewHistory = historyAction('suggestion-reviews', interaction);
  if (reviewHistory) return handleCommunityHistoryInteraction(interaction, suggestionReviewHistory(interaction, options, reviewHistory.entity.id));
  if (historyAction('suggestions', interaction)) return handleCommunityHistoryInteraction(interaction, suggestionHistory(interaction, options));
  const selected = route(interaction);
  if (!selected || ![interaction.id, interaction.guildId, interaction.channelId, interaction.user?.id, interaction.client?.user?.id].every(snowflake) ||
      interaction.deferred || interaction.replied ||
      !isOwnedMessage(interaction.message, interaction.client.user.id, selected.panel ? PANEL_IDS : suggestionCardIds(selected.id))) return false;
  let acknowledgementStarted = false;
  let acknowledgementConfirmed = false;
  try {
    const dir = dataDirectory(options);
    if (selected.action === IDS.mine) return openCommunityHistory(interaction, suggestionHistory(interaction, options));
    if (selected.action === 'status') {
      if (interaction.user.bot) throw problem('ACTION_FORBIDDEN');
      if (interaction.values?.length === 1 && interaction.values[0] === 'history') {
        return openCommunityHistory(interaction, suggestionReviewHistory(interaction, options, selected.id));
      }
      const form = await openReviewForm(dir, interaction, selected.id, options);
      acknowledgementStarted = true;
      await interaction.showModal(buildSuggestionReviewModal({ nonce: form.nonce, ideaNonce: selected.id, status: form.status }));
      acknowledgementConfirmed = true;
      return true;
    }
    if (selected.action !== IDS.submit) {
      // Observe rejection immediately even while this action waits in the card
      // queue; do not leave a rejected acknowledgement promise unhandled.
      acknowledgementStarted = true;
      const acknowledgement = interaction.deferReply({ flags: MessageFlags.Ephemeral })
        .then(() => { acknowledgementConfirmed = true; return { ok: true }; }, error => ({ ok: false, error }));
      if (!selected.panel && !interaction.user.bot) {
        if (selected.action === 'reviewForm') await submitReview(dir, interaction, selected.id, selected.formId, options, acknowledgement);
        else await changeIdea(dir, interaction, selected.id, selected.action, options, acknowledgement);
        return true;
      }
      const result = await acknowledgement;
      if (!result.ok) throw result.error;
    }
    if (interaction.user.bot) throw problem('ACTION_FORBIDDEN');
    if (selected.panel) await panelSource(dir, interaction);
    if (selected.action === IDS.submit) {
      const form = await openForm(dir, interaction, options);
      acknowledgementStarted = true;
      await interaction.showModal(buildSuggestionModal({ nonce: form.nonce }));
      acknowledgementConfirmed = true;
    }
    else if (selected.action === 'form') await submitForm(dir, interaction, selected.id, options);
    else if (selected.action === IDS.help) await editPrivate(interaction, buildSuggestionHelp());
  } catch (error) {
    // A rejected initial response can still have reached Discord. No second
    // initial reply, public mutation, or modal submission is authorized by it.
    if (acknowledgementStarted && !acknowledgementConfirmed) return true;
    const code = safeCode(error, EXTRA_CODES);
    const text = ['FORM_INVALID', 'FORM_EXPIRED'].includes(code)
      ? 'This form is expired, already used, or no longer available. Open a fresh suggestion form or select the status again on its original card.'
      : code === 'SUGGESTION_COOLDOWN' ? 'Please wait 10 minutes between suggestions. Your recent ideas are in My Suggestions.'
      : code === 'SUGGESTION_LIMIT' ? 'You already have 3 unresolved suggestions. Please wait until the team marks one Added or Declined before submitting another.'
      : code === 'ACTION_FORBIDDEN' ? 'Status changes are available to server administrators. Bots cannot submit suggestions or vote.'
      : code === 'ADMIN_REQUIRED' ? 'You no longer have current server administrator access. Your review was not published.'
      : code === 'ADMIN_STATE_UNCERTAIN' ? 'Current administrator access could not be verified. Your review was not published. Try again from the original suggestion’s status menu.'
      : code === 'VOTING_CLOSED' ? 'Voting is closed for this suggestion. You can still read its final status.'
      : code === 'REVIEW_STALE' ? 'This suggestion received a newer team decision. Open its status menu again to review the current decision. Your note was not published.'
      : code === 'MESSAGE_UNAVAILABLE' ? 'The original suggestion message is no longer available. It will not be posted again automatically.'
      : code === 'SUGGESTION_STORAGE_LIMIT' ? 'The suggestion queue has reached its current capacity. Please ask the team for help.'
      : 'This request could not be completed yet. Check My Suggestions before submitting another idea.';
    await answer(interaction, text).catch(() => {});
  }
  return true;
}

module.exports = { provisionSuggestions, handleSuggestionInteraction };

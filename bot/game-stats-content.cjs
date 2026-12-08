'use strict';

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, MessageFlags,
  ModalBuilder, SectionBuilder, SeparatorBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const { icon, emoji, brandedBanner } = require('./community-theme.cjs');

const GAME_STATS_VERSION = 'pet-crackers-game-stats-1';
const GAME_STATS_IDS = Object.freeze({ refresh: 'pc:stats:refresh', about: 'pc:stats:about',
  connect: 'pc:stats:connect', visit: 'pc:stats:visit', form: 'pc:stats:form:' });
const STALE_AFTER_MS = 5 * 60 * 1000;
const CLOCK_SKEW_TOLERANCE_MS = 5000;
const text = value => new TextDisplayBuilder().setContent(value);
function safeText(value, maxLength = 200) {
  const clean = String(value || '').replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, ' ').trim();
  let result = '';
  for (const point of clean) {
    const escaped = /[\\`*_{}\[\]()#+.!|>~-]/.test(point) ? '\\' + point : /[@<]/.test(point) ? point + '\u200B' : point;
    if (result.length + escaped.length > maxLength) return result + '…';
    result += escaped;
  }
  return result || 'Roblox experience';
}
function button(customId, label, style, name, fallback, ids) {
  return new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style)
    .setEmoji(emoji(ids, name, fallback));
}
function message(components, ephemeral = false) {
  return { flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
    components: components.map(component => component.toJSON()), allowedMentions: { parse: [], repliedUser: false } };
}
function metric(value) { return Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString('en-US') : 'Unavailable'; }
function details(state, timestamp, emojiIds) {
  const e = (name, fallback) => icon(emojiIds, name, fallback);
  if (!state?.config) return [
    text(`${e('pc_paw', '🐾')} **A new adventure is on the way.**\nGame will be available soon. Player counts, visits and favorites will appear here after Pet Crackers is published and connected.`),
    text(`${e('pc_bell', '🔔')} **Stay in the loop**\nWatch this channel for development news and the launch announcement.`),
  ];
  const snapshot = state.snapshot;
  if (!snapshot) return [
    text(`${e('pc_paw', '🐾')} **Roblox experience connected**\nStatistics are temporarily unavailable. The bot will check again automatically.`),
    text('-# Missing data is shown as unavailable, never as a made-up player count.'),
  ];
  const future = snapshot.fetchedAt > timestamp + CLOCK_SKEW_TOLERANCE_MS;
  const stale = !!state.lastError || future || timestamp - snapshot.fetchedAt > STALE_AFTER_MS;
  return [
    text('### ' + safeText(snapshot.name)),
    text(`${e('pc_chat', '💬')} **Playing now**  ${metric(snapshot.playing)}\n`
      + `${e('pc_paw', '🐾')} **Total visits**  ${metric(snapshot.visits)}\n`
      + `${e('pc_heart', '💜')} **Favorites**  ${metric(snapshot.favorites)}\n`
      + `${e('pc_star', '⭐')} **Players per server**  ${metric(snapshot.maxPlayers)}`),
    text((stale ? `${e('pc_alert', '⚠️')} **Last known values · Refresh delayed**`
      : `${e('pc_check', '✅')} **Public Roblox statistics**`)
      + (future ? '\nLast successful check time is unavailable.'
        : `\nLast successful check: <t:${Math.floor(snapshot.fetchedAt / 1000)}:R>.`)),
  ];
}
function buildGameStatsPanel({ state, timestamp = Date.now(), emojiIds = {} } = {}) {
  return message([
    new SectionBuilder().addTextDisplayComponents(text('## ' + icon(emojiIds, 'pc_paw', '🐾') + ' Pet Crackers · ' + (state?.config ? 'Live Stats' : 'Coming Soon')))
      .setButtonAccessory(button(GAME_STATS_IDS.visit, 'Visit Game', ButtonStyle.Secondary, 'pc_paw', '🐾', emojiIds)),
    brandedBanner('game-status'),
    ...details(state, timestamp, emojiIds),
    new SeparatorBuilder().setDivider(true),
    new ActionRowBuilder().addComponents(
      button(GAME_STATS_IDS.refresh, 'Refresh', ButtonStyle.Success, 'pc_refresh', '🔄', emojiIds),
      button(GAME_STATS_IDS.about, 'About Stats', ButtonStyle.Secondary, 'pc_book', '📖', emojiIds),
      button(GAME_STATS_IDS.connect, 'Connect Game', ButtonStyle.Secondary, 'pc_key', '🔑', emojiIds),
    ),
    text(state?.config ? '-# Checks about every 2 minutes. Roblox may cache its own figures. Connect Game is for administrators.'
      : '-# Administrators can use Connect Game once the public Roblox page is ready. Live statistics will begin after connection.'),
  ]);
}
function buildGameStatsReply({ state, timestamp = Date.now(), emojiIds = {}, note } = {}) {
  const components = [text('## ' + icon(emojiIds, 'pc_paw', '🐾') + ' Game Statistics'), ...details(state, timestamp, emojiIds)];
  if (note) components.push(text('-# ' + safeText(note, 500)));
  return message(components, true);
}
function buildStatsAbout({ emojiIds = {} } = {}) {
  return message([
    text('## ' + icon(emojiIds, 'pc_book', '📖') + ' About These Numbers'),
    text('🐾 **Playing now** — The concurrent player count reported publicly by Roblox.\n\n'
      + '👣 **Total visits** — Cumulative visits, not unique people.\n\n'
      + '💜 **Favorites** — The public favorite count, when Roblox provides it.\n\n'
      + '⭐ **Players per server** — The capacity of one game server, not the number of running servers.'),
    text('Automatic checks and Refresh share a **2-minute cooldown**. Roblox may cache its own figures. If a statistics request fails, the last successful snapshot stays visible and is labelled **Last known values**.'),
    text('Administrator connection checks have a separate **2-minute server-wide cooldown**. Roblox rate limits pause both types of check together. A failed connection check preserves the current game and its last known values.'),
    text('-# Pet hatches, coins, purchases and individual player progress require a separate connection to the game. This panel does not invent or estimate those values.'),
  ], true);
}
function buildConnectGameModal(formNonce, connected = false) {
  if (typeof formNonce !== 'string' || !/^[a-f0-9]{24}$/.test(formNonce)) throw new TypeError('Invalid game connection nonce.');
  return new ModalBuilder().setCustomId(GAME_STATS_IDS.form + formNonce)
    .setTitle(connected ? 'Replace Connected Game' : 'Connect Pet Crackers')
    .addLabelComponents(new LabelBuilder().setLabel('Public Roblox game link or Place ID')
      .setDescription(connected ? 'Submitting replaces the connected experience after Roblox verifies it.' : 'Use the public game page, not a private-server invitation. No token or cookie needed.')
      .setTextInputComponent(new TextInputBuilder().setCustomId('game').setStyle(TextInputStyle.Short)
        .setRequired(true).setMinLength(1).setMaxLength(300).setPlaceholder('https://www.roblox.com/games/123456789/Pet-Crackers')));
}
function buildStatsNotice(content) { return message([text(content)], true); }
function buildGameLink(url) {
  if (typeof url !== 'string' || !/^https:\/\/www\.roblox\.com\/games\/[1-9][0-9]{0,15}$/.test(url)) throw new TypeError('Invalid game URL.');
  return message([text('## 🐾 Visit Pet Crackers'), text('Open the connected experience on Roblox.'),
    new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Open Game').setURL(url).setEmoji('🐾'))], true);
}

module.exports = { GAME_STATS_VERSION, GAME_STATS_IDS, STALE_AFTER_MS, CLOCK_SKEW_TOLERANCE_MS, buildGameStatsPanel, buildGameStatsReply,
  buildStatsAbout, buildConnectGameModal, buildStatsNotice, buildGameLink };

'use strict';

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder,
  MessageFlags,
  SectionBuilder, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder,
} = require('discord.js');

const PANEL_VERSION = 'pet-crackers-panel-5';
const { buildLocalizedInfo } = require('./localized-content.cjs');
const CUSTOM_ID_PREFIX = 'pc:panel:';
const TOPICS = Object.freeze(['visit_game', 'rules', 'levels', 'boosters', 'creator', 'links', 'codes', 'giveaways']);
const ASSET_ROOT = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-red-2/';
const BANNER_URL = ASSET_ROOT + 'welcome.webp';
const HEADER_URLS = Object.freeze(Object.fromEntries(TOPICS.filter(topic => topic !== 'visit_game')
  .map(topic => [topic, ASSET_ROOT + topic + '.webp'])));
const ACCENT = 0xD21D27;

function isSnowflake(value) { return typeof value === 'string' && /^[0-9]{16,22}$/.test(value); }
function validGameUrl(value) { return typeof value === 'string' && /^https:\/\/www\.roblox\.com\/games\/[1-9][0-9]{0,15}$/.test(value); }
function channel(channels, key) { return isSnowflake(channels[key]) ? `<#${channels[key]}>` : `**#${key}**`; }
function icon(emojiIds, name, fallback) {
  return isSnowflake(emojiIds[name]) ? `<:${name}:${emojiIds[name]}>` : fallback;
}
function button(topic, label, style, name, fallback, emojiIds) {
  const emoji = isSnowflake(emojiIds[name]) ? { id: emojiIds[name], name, animated: false } : { name: fallback };
  return new ButtonBuilder().setCustomId(CUSTOM_ID_PREFIX + topic).setLabel(label).setStyle(style).setEmoji(emoji);
}
function text(content) { return new TextDisplayBuilder().setContent(content); }
function separator() { return new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small); }
function message(components, ephemeral = false) {
  return {
    flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
    components: components.map(component => component.toJSON()),
    allowedMentions: { parse: [], repliedUser: false },
  };
}

function buildWelcomePanel({ channels = {}, emojiIds = {}, bannerUrl = BANNER_URL, gameUrl } = {}) {
  const heading = new SectionBuilder()
    .addTextDisplayComponents(text(`## ${icon(emojiIds, 'pc_book', '📖')} Welcome to Pet Crackers`))
    .setButtonAccessory(button('visit_game', 'Visit Game', ButtonStyle.Secondary, 'pc_paw', '🐾', emojiIds));
  const introduction = [
    'Welcome to the official **Pet Crackers** community!',
    'Meet your fellow players, follow development, and get ready for launch.',
    `-# ${icon(emojiIds, 'pc_paw', '🐾')} Game status · ${validGameUrl(gameUrl) ? 'Roblox page connected' : 'Coming soon'}`,
  ].join('\n');
  const guide = [
    `${icon(emojiIds, 'pc_bell', '🔔')} **News & previews**\n${channel(channels, 'announcements')} · ${channel(channels, 'updates')}`,
    `${icon(emojiIds, 'pc_chat', '💬')} **Make yourself at home**\n${channel(channels, 'general')} · ${channel(channels, 'media')} · ${channel(channels, 'hangout')}`,
    `${icon(emojiIds, 'pc_gift', '🎁')} **Codes & community rewards**\n${channel(channels, 'codes')} · ${channel(channels, 'giveaways')}`,
    `${icon(emojiIds, 'pc_ticket', '🎟️')} **Help, ideas & applications**\n${channel(channels, 'support')} · ${channel(channels, 'bug-reports')} · ${channel(channels, 'suggestions')}`,
  ].join('\n\n');
  const firstRow = new ActionRowBuilder().addComponents(
    button('rules', 'Server Rules', ButtonStyle.Secondary, 'pc_book', '📖', emojiIds),
    button('levels', 'Level Perks', ButtonStyle.Success, 'pc_luck', '🍀', emojiIds),
    button('boosters', 'Booster Perks', ButtonStyle.Primary, 'pc_star', '⭐', emojiIds),
  );
  const secondRow = new ActionRowBuilder().addComponents(
    button('creator', 'Content Creator', ButtonStyle.Secondary, 'pc_crown', '👑', emojiIds),
    button('links', 'Links', ButtonStyle.Secondary, 'pc_mail', '🔗', emojiIds),
    button('codes', 'Codes', ButtonStyle.Secondary, 'pc_ticket', '🎟️', emojiIds),
    button('giveaways', 'Giveaways', ButtonStyle.Secondary, 'pc_gift', '🎁', emojiIds),
  );
  // Keep the main message directly on Discord's chat background. A Container
  // would add the filled card and accent stripe the user asked to remove.
  return message([
    heading,
    text(introduction),
    separator(),
    text('### 🧭 YOUR SERVER'),
    text(guide),
    separator(),
    text('### ⚡ QUICK ACCESS'),
    firstRow,
    secondRow,
    separator(),
    new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setCustomId('pc:lang:open').setLabel('Change Language')
      .setStyle(ButtonStyle.Secondary).setEmoji({ name: '🌐' })),
    text('-# Choose a topic or change your language. Your settings and information open privately.'),
  ]);
}

function infoCard(topic, title, body, footer) {
  const card = new ContainerBuilder().setAccentColor(ACCENT)
    .addTextDisplayComponents(text('## ' + title))
    .addTextDisplayComponents(text(body));
  if (footer) card
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(text('-# ' + footer));
  return message([card], true);
}

function buildInfoReply(topic, { channels = {}, emojiIds = {}, gameUrl, locale = 'en' } = {}) {
  if (locale !== 'en') return buildLocalizedInfo(topic, { channels, gameUrl, locale });
  const e = (name, fallback) => icon(emojiIds, name, fallback);
  const c = key => channel(channels, key);
  switch (topic) {
    case 'visit_game':
      if (validGameUrl(gameUrl)) return message([
        text('## ' + e('pc_paw', '🐾') + ' Visit Pet Crackers'),
        text('Open the connected experience on Roblox.'),
        new ActionRowBuilder().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link)
          .setLabel('Open Game').setURL(gameUrl).setEmoji('🐾')),
      ], true);
      return { content: 'Game will be available soon.', flags: MessageFlags.Ephemeral, allowedMentions: { parse: [], repliedUser: false } };
    case 'rules':
      return infoCard('rules', `${e('pc_book', '📖')} Server Rules`, [
        `${e('pc_heart', '💜')} **Be respectful.** No harassment, hate speech, threats or personal attacks.`,
        `${e('pc_shield', '🛡️')} **Keep it safe.** No explicit content, scams, suspicious links or sharing private information.`,
        `${e('pc_chat', '💬')} **Keep chat clean.** Use the right channels. No spam, excessive pings or unapproved advertising.`,
        `${e('pc_check', '✅')} **Play fairly.** No exploits, cheats, account trading or attempts to scam other players.`,
        `${e('pc_alert', '⚠️')} **Report problems.** Share reproducible bugs in ${c('bug-reports')}; report sensitive issues to staff privately.`,
        `${e('pc_paw', '🐾')} **Respect the team.** Follow staff instructions and Discord and Roblox community rules.`,
      ].join('\n\n'), 'A friendly community starts with how we treat each other.');
    case 'levels':
      return infoCard('levels', `${e('pc_luck', '🍀')} Level Perks`, [
        '⭐ **Seven milestones for your Pet Crackers journey.** Each level has its own community role:',
        `${e('pc_chat', '💬')} **Earn XP by joining the conversation**\nMessages in ${c('general')} and ${c('media')} earn **15 XP**, at most once every **60 seconds**. Use **/rank** for your progress and **/leaderboard** for the top 10.`,
        `${e('pc_paw', '🐾')} **Level 1 · Newcomer**\nThe mint-coloured starting rank. Welcome to the community!`,
        `${e('pc_luck', '🍀')} **Level 5 · Little Explorer**\nA cyan role for your first milestone.`,
        `${e('pc_star', '⭐')} **Level 10 · Hatchling**\nA blue role to mark your progress.`,
        `${e('pc_heart', '💜')} **Level 25 · Pet Explorer**\nA violet community rank.`,
        `${e('pc_gem', '💎')} **Level 50 · Star Collector**\nA lilac role and planned eligibility for community spotlights.`,
        `${e('pc_trophy', '🏆')} **Level 75 · Pet Champion**\nA gold role for a major community milestone.`,
        `${e('pc_crown', '👑')} **Level 100 · Cracker Legend**\nA rose-coloured role. An exclusive launch cosmetic is planned.`,
      ].join('\n\n'), 'Your highest earned milestone role is assigned automatically. In-game rewards remain planned and are not available yet.');
    case 'boosters':
      return infoCard('boosters', `${e('pc_star', '⭐')} Booster Perks`, [
        '💜 **Thank you for supporting Pet Crackers!**',
        `${e('pc_crown', '👑')} **Custom Role**\nRequest your own role name and colour, subject to staff approval.`,
        `${e('pc_ticket', '🎟️')} **Priority Support Requests**\nOpen a private ticket in ${c('support')} and mention your booster status. The team reviews priority requests manually.`,
        `${e('pc_heart', '💜')} **Supporter Recognition**\nStand out with the server booster badge.`,
        `${e('pc_gift', '🎁')} **In-game Extras · Planned**\nA supporter title and cosmetic reward are planned for launch.`,
        `📩 To request your custom role, contact the team in ${c('support')}.`,
      ].join('\n\n'), 'In-game rewards are not available yet. We will announce the final perks before launch.');
    case 'creator':
      return infoCard('creator', `${e('pc_crown', '👑')} Content Creator`, [
        '🎬 **Make videos, stream your adventures, or create helpful guides.** We are looking for original content and a positive community spirit.',
        `${e('pc_mail', '📩')} **How to apply**\nOpen ${c('support')} and choose **Apply as Creator**. The private application form asks for your profiles, content examples and plans for Pet Crackers.`,
        `${e('pc_star', '⭐')} **What we look for**\nQuality, consistency and community involvement. Keep your content respectful, honest and in line with our server rules.`,
        `${e('pc_ticket', '🎟️')} **Your private application ticket**\nYou and server administrators can follow the review there. Use **My Applications** in ${c('support')} to return to it. Approved applicants receive the **Content Creator** role.`,
      ].join('\n\n'), 'One pending application per type. The team reviews each application individually; game access and in-game rewards are not guaranteed.');
    case 'links':
      return infoCard('links', `${e('pc_mail', '🔗')} Official Links`, [
        '🔗 All of our official pages will live right here.',
        '🎵 **TikTok:** Placeholder\n▶️ **YouTube:** Placeholder\n🧩 **Roblox Group:** Placeholder',
        `${e('pc_paw', '🐾')} **Game:** ${validGameUrl(gameUrl) ? '[Open on Roblox](' + gameUrl + ')' : 'Coming soon'}`,
      ].join('\n\n'), 'Official links will be added when they are ready.');
    case 'codes':
      return infoCard('codes', `${e('pc_ticket', '🎟️')} Game Codes`, [
        `${e('pc_gift', '🎁')} **Team-listed rewards**\nOpen **Active Codes** in ${c('codes')} to find codes published by the team. If none are listed, check back after an announcement.`,
        `${e('pc_bell', '🔔')} **Read the code card**\nEach card shows the reward description and a known expiry date when supplied. Expired and withdrawn codes are labelled clearly.`,
        `${e('pc_book', '📖')} **How to redeem**\nCopy the code and follow the game's redemption instructions once the game is available. The bot lists codes; it does not redeem them or grant items.`,
      ].join('\n\n'), 'Listed codes are supplied by administrators. In-game validity and redemption are controlled by the game.');
    case 'giveaways':
      return infoCard('giveaways', `${e('pc_gift', '🎁')} Giveaways`, [
        `🎁 **How to join**\n${e('pc_paw', '🐾')} Open **Active Giveaways** in ${c('giveaways')}.\n${e('pc_book', '📖')} Read the prize and closing time.\n${e('pc_check', '✅')} Choose **Enter Giveaway** to enter, or **Leave** before it ends.\n${e('pc_trophy', '🏆')} Winners are drawn automatically and shown on the same card.`,
        `👑 **Want to host one?**\n${e('pc_crown', '👑')} Administrators can use **Create Giveaway** for a duration of **10 minutes to 7 days** and **1–10 winners**. Members can propose a prize through a ticket in ${c('support')}.`,
        `${e('pc_shield', '🛡️')} Prizes are free to claim. We never need your password.`,
      ].join('\n\n'), 'One free entry per member. Staff confirm eligibility and arrange prizes; the bot does not grant game items.');
    default:
      throw new RangeError('Unknown community panel topic.');
  }
}

module.exports = { PANEL_VERSION, CUSTOM_ID_PREFIX, TOPICS, BANNER_URL, HEADER_URLS, buildWelcomePanel, buildInfoReply };

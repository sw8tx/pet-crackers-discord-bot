'use strict';

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder,
  MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags,
  SectionBuilder, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder,
} = require('discord.js');

const PANEL_VERSION = 'pet-crackers-panel-3';
const CUSTOM_ID_PREFIX = 'pc:panel:';
const TOPICS = Object.freeze(['visit_game', 'rules', 'levels', 'boosters', 'creator', 'links', 'codes', 'giveaways']);
const ASSET_ROOT = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-v2/';
const BANNER_URL = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-v1/banner.webp';
const HEADER_URLS = Object.freeze(Object.fromEntries(TOPICS.filter(topic => topic !== 'visit_game')
  .map(topic => [topic, ASSET_ROOT + topic + '.webp'])));
const ACCENT = 0xA97BFF;

function isSnowflake(value) { return typeof value === 'string' && /^[0-9]{16,22}$/.test(value); }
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
function gallery(url, description) {
  return new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(url).setDescription(description));
}
function message(components, ephemeral = false) {
  return {
    flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
    components: components.map(component => component.toJSON()),
    allowedMentions: { parse: [], repliedUser: false },
  };
}

function buildWelcomePanel({ channels = {}, emojiIds = {}, bannerUrl = BANNER_URL } = {}) {
  const heading = new SectionBuilder()
    .addTextDisplayComponents(text(`## ${icon(emojiIds, 'pc_book', '📖')} Welcome to Pet Crackers`))
    .setButtonAccessory(button('visit_game', 'Visit Game', ButtonStyle.Secondary, 'pc_paw', '🐾', emojiIds));
  const introduction = [
    'Welcome to the official **Pet Crackers** community!',
    'Meet your fellow players, follow development, and get ready for launch.',
    `-# ${icon(emojiIds, 'pc_paw', '🐾')} Game status · Coming soon`,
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
    gallery(bannerUrl, 'Pet Crackers rules banner with a purple book and paw'),
    text(introduction),
    separator(),
    text(guide),
    separator(),
    firstRow,
    secondRow,
    text('-# Choose a topic. The information opens just for you.'),
  ]);
}

function infoCard(topic, title, body, footer) {
  const card = new ContainerBuilder().setAccentColor(ACCENT)
    .addTextDisplayComponents(text('## ' + title))
    .addMediaGalleryComponents(gallery(HEADER_URLS[topic], title.replace(/<:[^>]+>/g, '').trim() + ' — Pet Crackers'))
    .addTextDisplayComponents(text(body));
  if (footer) card
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(text('-# ' + footer));
  return message([card], true);
}

function buildInfoReply(topic, { channels = {}, emojiIds = {} } = {}) {
  const e = (name, fallback) => icon(emojiIds, name, fallback);
  const c = key => channel(channels, key);
  switch (topic) {
    case 'visit_game':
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
        '**Seven milestones for your Pet Crackers journey.** Each level has its own community role:',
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
        '**Thank you for supporting Pet Crackers!**',
        `${e('pc_crown', '👑')} **Custom Role**\nRequest your own role name and colour, subject to staff approval.`,
        `${e('pc_ticket', '🎟️')} **Priority Support**\nA priority place in the support queue when the ticket system opens.`,
        `${e('pc_heart', '💜')} **Supporter Recognition**\nStand out with the server booster badge.`,
        `${e('pc_gift', '🎁')} **In-game Extras · Planned**\nA supporter title and cosmetic reward are planned for launch.`,
        `To request your custom role, contact the team in ${c('support')}.`,
      ].join('\n\n'), 'In-game rewards are not available yet. We will announce the final perks before launch.');
    case 'creator':
      return infoCard('creator', `${e('pc_crown', '👑')} Content Creator`, [
        '**Make videos, stream your adventures, or create helpful guides.** We are looking for original content and a positive community spirit.',
        `${e('pc_mail', '📩')} **How to apply**\nOpen ${c('support')} and choose **Apply as Creator**. The private application form asks for your profiles, content examples and plans for Pet Crackers.`,
        `${e('pc_star', '⭐')} **What we look for**\nQuality, consistency and community involvement. Keep your content respectful, honest and in line with our server rules.`,
        `${e('pc_ticket', '🎟️')} **Your private application ticket**\nYou and server administrators can follow the review there. Use **My Applications** in ${c('support')} to return to it. Approved applicants receive the **Content Creator** role.`,
      ].join('\n\n'), 'One pending application per type. The team reviews each application individually; game access and in-game rewards are not guaranteed.');
    case 'links':
      return infoCard('links', `${e('pc_mail', '🔗')} Official Links`, [
        'All of our official pages will live right here.',
        '🎵 **TikTok:** Placeholder\n▶️ **YouTube:** Placeholder\n🧩 **Roblox Group:** Placeholder',
        `${e('pc_paw', '🐾')} **Game:** Coming soon`,
      ].join('\n\n'), 'Official links will be added when they are ready.');
    case 'codes':
      return infoCard('codes', `${e('pc_ticket', '🎟️')} Game Codes`, [
        `${e('pc_gift', '🎁')} **A little bonus for your next adventure.**\nOfficial reward codes will be posted in ${c('codes')}.`,
        `${e('pc_bell', '🔔')} **Where to find them**\nFollow the codes channel for launch rewards and future milestones.`,
        `${e('pc_book', '📖')} **How to redeem**\nEach code post will explain the reward, how to redeem it, and its expiry date if there is one.`,
        '**No game codes are available yet.** Game will be available soon.',
      ].join('\n\n'), 'All official codes will be shared in the codes channel.');
    case 'giveaways':
      return infoCard('giveaways', `${e('pc_gift', '🎁')} Giveaways`, [
        `**How to join**\n${e('pc_paw', '🐾')} Open an official post in ${c('giveaways')}.\n${e('pc_book', '📖')} Read the prize, entry requirements and closing time.\n${e('pc_check', '✅')} Press the entry button and follow that post's instructions.\n${e('pc_trophy', '🏆')} Check the winner announcement for claim details.`,
        `**Want to host one?**\n${e('pc_ticket', '🎟️')} Contact staff in ${c('support')} with your prize, number of winners and proposed duration. The team will review and publish approved community giveaways.`,
        `${e('pc_shield', '🛡️')} Prizes are free to claim. We never need your password.`,
      ].join('\n\n'), 'Entries open when an official giveaway is posted.');
    default:
      throw new RangeError('Unknown community panel topic.');
  }
}

module.exports = { PANEL_VERSION, CUSTOM_ID_PREFIX, TOPICS, BANNER_URL, HEADER_URLS, buildWelcomePanel, buildInfoReply };

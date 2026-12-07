'use strict';

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder,
  MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags,
  SectionBuilder, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder,
} = require('discord.js');

const PANEL_VERSION = 'pet-crackers-panel-1';
const CUSTOM_ID_PREFIX = 'pc:panel:';
const TOPICS = Object.freeze(['visit_game', 'rules', 'levels', 'boosters', 'creator', 'links', 'codes', 'giveaways']);
const BANNER_URL = 'https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-v1/banner.webp';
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
  const banner = new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder()
    .setURL(bannerUrl).setDescription('Pet Crackers community rules banner'));
  const introduction = [
    'Welcome to the official **Pet Crackers** community!',
    '',
    `- ${icon(emojiIds, 'pc_refresh', '🔄')} Check ${channel(channels, 'updates')} for game news and progress.`,
    `- ${icon(emojiIds, 'pc_bell', '🔔')} Find important announcements in ${channel(channels, 'announcements')}.`,
    `- ${icon(emojiIds, 'pc_alert', '⚠️')} Report bugs in ${channel(channels, 'bug-reports')} and share ideas in ${channel(channels, 'suggestions')}.`,
    `- ${icon(emojiIds, 'pc_chat', '💬')} Meet the community in ${channel(channels, 'general')} or join ${channel(channels, 'hangout')}.`,
    `- ${icon(emojiIds, 'pc_ticket', '🎟️')} Look for game codes in ${channel(channels, 'codes')}.`,
    `- ${icon(emojiIds, 'pc_gift', '🎁')} Discover community giveaways in ${channel(channels, 'giveaways')}.`,
  ].join('\n');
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
  return message([heading, banner, text(introduction), separator(), firstRow, secondRow,
    text('-# Select a button to view more information.')]);
}

function infoCard(title, body) {
  return message([new ContainerBuilder().setAccentColor(ACCENT)
    .addTextDisplayComponents(text('## ' + title))
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(text(body))], true);
}

function buildInfoReply(topic, { channels = {}, emojiIds = {} } = {}) {
  const e = (name, fallback) => icon(emojiIds, name, fallback);
  const c = key => channel(channels, key);
  switch (topic) {
    case 'visit_game':
      return { content: 'Game will be available soon.', flags: MessageFlags.Ephemeral, allowedMentions: { parse: [], repliedUser: false } };
    case 'rules':
      return infoCard(`${e('pc_book', '📖')} Server Rules`, [
        `${e('pc_heart', '💜')} **Be respectful.** No harassment, hate speech, threats or personal attacks.`,
        `${e('pc_shield', '🛡️')} **Keep it safe.** No explicit content, scams, suspicious links or sharing private information.`,
        `${e('pc_chat', '💬')} **Keep chat clean.** Use the right channels. No spam, excessive pings or unapproved advertising.`,
        `${e('pc_check', '✅')} **Play fairly.** No exploits, cheats, account trading or attempts to scam other players.`,
        `${e('pc_alert', '⚠️')} **Report problems.** Share reproducible bugs in ${c('bug-reports')}; report sensitive issues to staff privately.`,
        `${e('pc_paw', '🐾')} **Respect the team.** Follow staff instructions and Discord and Roblox community rules.`,
        '-# Help us keep Pet Crackers friendly, fair and welcoming.',
      ].join('\n\n'));
    case 'levels':
      return infoCard(`${e('pc_luck', '🍀')} Level Perks`, [
        '**A little progress, a little extra sparkle.**',
        '',
        `${e('pc_paw', '🐾')} **Level 10 · Hatchling** — Your first community rank and a milestone badge.`,
        `${e('pc_star', '⭐')} **Level 25 · Pet Explorer** — A special role colour and an Explorer badge.`,
        `${e('pc_gem', '💎')} **Level 50 · Star Collector** — A Collector rank and eligibility for community spotlights.`,
        `${e('pc_crown', '👑')} **Level 100 · Cracker Legend** — A Legend rank and a planned launch cosmetic.`,
        '',
        '-# Planned rewards. Level tracking and reward claims are not active yet; details will be announced before launch.',
      ].join('\n'));
    case 'boosters':
      return infoCard(`${e('pc_star', '⭐')} Booster Perks`, [
        '**Thank you for supporting Pet Crackers!**',
        '',
        `${e('pc_crown', '👑')} **Custom Role** — Request your own role name and colour, subject to staff approval.`,
        `${e('pc_ticket', '🎟️')} **Priority Support** — A priority place in the support queue when tickets open.`,
        `${e('pc_heart', '💜')} **Supporter Recognition** — Stand out with the server booster badge.`,
        `${e('pc_gift', '🎁')} **In-game Extras** — A supporter title and cosmetic reward are planned for launch.`,
        '',
        `Contact the team in ${c('support')} about your role. In-game perks will be announced when available.`,
      ].join('\n'));
    case 'creator':
      return infoCard(`${e('pc_crown', '👑')} Content Creator`, [
        '**Create something worth sharing.**',
        '',
        `${e('pc_paw', '🐾')} Make original Pet Crackers videos, streams, guides or community content.`,
        `${e('pc_check', '✅')} Keep your content respectful, honest and in line with our server rules.`,
        `${e('pc_mail', '📩')} Apply through a **Content Creator ticket** with your profile links, 2–3 examples and a short introduction.`,
        `${e('pc_star', '⭐')} The team reviews content quality, consistency and community involvement.`,
        '',
        `**Applications open with the ticket system.** Watch ${c('announcements')} for the opening notice.`,
      ].join('\n'));
    case 'links':
      return infoCard(`${e('pc_mail', '🔗')} Official Links`, [
        '**TikTok:** Placeholder',
        '**YouTube:** Placeholder',
        '**Roblox Group:** Placeholder',
        '**Game:** Coming soon',
        '',
        '-# Official links will be added here when they are ready.',
      ].join('\n'));
    case 'codes':
      return infoCard(`${e('pc_ticket', '🎟️')} Game Codes`, [
        `${e('pc_gift', '🎁')} Official reward codes will be posted in ${c('codes')}.`,
        `${e('pc_bell', '🔔')} Follow that channel for launch codes and future milestones.`,
        `${e('pc_book', '📖')} Each code post will include its reward, expiry date if applicable and redemption instructions.`,
        '**No game codes are available yet.** Game will be available soon.',
      ].join('\n\n'));
    case 'giveaways':
      return infoCard(`${e('pc_gift', '🎁')} Giveaways`, [
        `**How to join**`,
        `${e('pc_paw', '🐾')} Open a giveaway in ${c('giveaways')} and read its prize, requirements and closing time.`,
        `${e('pc_check', '✅')} Use the entry button on that giveaway post and follow its entry instructions.`,
        `${e('pc_trophy', '🏆')} Winners and claim instructions will be announced by the team. Never share passwords or pay a fee to claim a prize.`,
        '',
        '**Want to host one?**',
        `${e('pc_ticket', '🎟️')} Contact staff in ${c('support')} with the prize, number of winners and proposed duration. Staff will approve and publish community giveaways.`,
        '',
        '-# Giveaway entries open when an official giveaway is posted.',
      ].join('\n'));
    default:
      throw new RangeError('Unknown community panel topic.');
  }
}

module.exports = { PANEL_VERSION, CUSTOM_ID_PREFIX, TOPICS, BANNER_URL, buildWelcomePanel, buildInfoReply };

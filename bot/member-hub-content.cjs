'use strict';

const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder, SeparatorBuilder, TextDisplayBuilder, SectionBuilder,
} = require('discord.js');
const { icon, emoji, brandedPanelHeader } = require('./community-theme.cjs');
const { buildLocalizedInfo, ui } = require('./localized-content.cjs');
const { term } = require('./ui-terms.cjs');

const HUB_VERSION = 'pet-crackers-member-hub-1';
const HUB_IDS = Object.freeze({ roles: 'pc:member:roles', profile: 'pc:member:profile', guide: 'pc:member:guide',
  rules: 'pc:member:rules', icons: 'pc:member:icons', select: 'pc:member:select:' });
const ROLE_SPECS = Object.freeze([
  { key: 'member', name: 'Community Member', color: 0xBCA7FF, icon: 'pc_paw', fallback: '🐾', description: 'A community badge for acknowledging the server rules.' },
  { key: 'updates', name: 'Game Updates', color: 0xA6CBFA, icon: 'pc_bell', fallback: '🔔', description: 'Opt in to game news and update announcements.' },
  { key: 'giveaways', name: 'Giveaway Ping', color: 0xF5C67B, icon: 'pc_gift', fallback: '🎁', description: 'Opt in to community giveaway announcements.' },
  { key: 'playtests', name: 'Playtest Ping', color: 0x99D7C6, icon: 'pc_potion', fallback: '🧪', description: 'Hear when the team announces playtests.' },
  { key: 'events', name: 'Event Ping', color: 0xF1AACC, icon: 'pc_star', fallback: '⭐', description: 'Opt in to community events and activities.' },
  { key: 'pc', name: 'PC Player', color: 0xBFC8DD, icon: 'pc_cracker', fallback: '🖥️', description: 'Show that you play on a computer.' },
  { key: 'mobile', name: 'Mobile Player', color: 0xBFC8DD, icon: 'pc_heart', fallback: '📱', description: 'Show that you play on a phone or tablet.' },
  { key: 'console', name: 'Console Player', color: 0xBFC8DD, icon: 'pc_boost', fallback: '🎮', description: 'Show that you play on a console.' },
].map(Object.freeze));
const SELECTABLE = ROLE_SPECS.filter(role => role.key !== 'member');
const text = value => new TextDisplayBuilder().setContent(value);
const sep = () => new SeparatorBuilder().setDivider(true);
const channel = (channels, key) => /^[0-9]{16,22}$/.test(channels?.[key]) ? `<#${channels[key]}>` : '**#' + key + '**';
function message(components, ephemeral = false) {
  return { flags: MessageFlags.IsComponentsV2 | (ephemeral ? MessageFlags.Ephemeral : 0),
    components: components.map(component => component.toJSON()), allowedMentions: { parse: [], repliedUser: false } };
}
function button(key, label, style, glyph, fallback, ids) {
  return new ButtonBuilder().setCustomId(HUB_IDS[key]).setLabel(label).setStyle(style).setEmoji(emoji(ids, glyph, fallback));
}
function buildMemberHub({ channels = {}, emojiIds = {} } = {}) {
  const i = (name, fallback) => icon(emojiIds, name, fallback);
  return message([
    new SectionBuilder()
      .addTextDisplayComponents(text(`## ${i('pc_paw', '🐾')} Your Pet Crackers Home`))
      .setButtonAccessory(button('profile', 'My Profile', ButtonStyle.Secondary, 'pc_paw', '🐾', emojiIds)),
    text('Personalize your community experience · choose roles, explore the server and track your progress.'),
    text('### 01 · GET STARTED'),
    text(`${i('pc_book', '📖')} **Start with the rules**\nRead ${channel(channels, 'rules')}, then mark them as read below. You will receive the **Community Member** badge.\n\n`
      + `${i('pc_bell', '🔔')} **Choose what you hear about**\nPick your news, giveaway, playtest and event roles. You can also show which platforms you play on.\n\n`
      + `${i('pc_chat', '💬')} **Meet the community**\nSay hello in ${channel(channels, 'general')}, share a moment in ${channel(channels, 'media')}, or bring an idea to ${channel(channels, 'suggestions')}.`),
    sep(),
    text('### 02 · YOUR CONTROLS'),
    new ActionRowBuilder().addComponents(
      button('roles', 'Choose Roles', ButtonStyle.Success, 'pc_sparkles', '✨', emojiIds),
      button('guide', 'Server Guide', ButtonStyle.Secondary, 'pc_scroll', '📜', emojiIds),
    ),
    new ActionRowBuilder().addComponents(
      button('rules', "I've Read the Rules", ButtonStyle.Primary, 'pc_check', '✅', emojiIds),
      button('icons', 'Icon Pack', ButtonStyle.Secondary, 'pc_heart', '💜', emojiIds),
    ),
    text('-# These community roles carry no moderation powers or private-channel access. Game access and in-game rewards are managed separately.'),
  ]);
}
function buildRolePicker({ nonce, selected = [], emojiIds = {}, locale = 'en' }) {
  if (!/^[a-f0-9]{24}$/.test(nonce)) throw new TypeError('Invalid member preferences nonce.');
  const menu = new StringSelectMenuBuilder().setCustomId(HUB_IDS.select + nonce)
    .setPlaceholder(term(locale, 'rolePicker')).setMinValues(0).setMaxValues(SELECTABLE.length)
    .addOptions(SELECTABLE.map(role => new StringSelectMenuOptionBuilder().setLabel(role.name).setValue(role.key)
      .setDescription(role.description).setEmoji(emoji(emojiIds, role.icon, role.fallback)).setDefault(selected.includes(role.key))));
  return message([
    text('## ' + icon(emojiIds, 'pc_sparkles', '✨') + ' ' + (locale === 'en' ? 'Make It Yours' : ui(locale, 'roles'))),
    text(locale === 'en' ? 'Select every role you want to keep. Unselected notification and platform roles will be removed. You can select none to opt out.\n\nThe team uses notification roles for relevant announcements; choosing **Playtest Ping** does not approve a tester application.'
      : term(locale, 'roleHint')),
    new ActionRowBuilder().addComponents(menu),
    text('-# ' + (locale === 'en' ? 'This menu belongs to you and expires after 15 minutes. Open Choose Roles again to change your preferences later.' : term(locale, 'rolesExpire'))),
  ], true);
}
function buildMemberStatus(content, emojiIds = {}, title = 'Community Profile') {
  return message([text('## ' + icon(emojiIds, 'pc_paw', '🐾') + ' ' + title), text(content)], true);
}
function safeRoleName(value) {
  let output = '';
  const cleaned = value.replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  for (const point of cleaned) {
    const escaped = /[\\`*_{}\[\]()#+.!|>~-]/.test(point) ? '\\' + point : /[@<]/.test(point) ? point + '\u200B' : point;
    if (output.length + escaped.length > 80) return output + '…';
    output += escaped;
  }
  return output || 'Unnamed role';
}
function buildMemberProfile({ userId, progress = null, roles = null, rulesReadAt = null, pending = null, channels = {}, emojiIds = {}, locale = 'en' }) {
  if (!/^[0-9]{16,22}$/.test(userId) || (progress !== null && progress.userId !== userId) ||
      (roles !== null && (!Array.isArray(roles) || roles.length !== ROLE_SPECS.length ||
        new Set(roles.map(role => role.key)).size !== ROLE_SPECS.length ||
        roles.some(role => !ROLE_SPECS.some(spec => spec.key === role.key) || typeof role.name !== 'string' ||
          !['held', 'not-held', 'missing', 'not-configured'].includes(role.state) || typeof role.changed !== 'boolean')))) {
    throw new TypeError('Invalid member profile projection.');
  }
  const i = (name, fallback) => icon(emojiIds, name, fallback);
  const number = value => value.toLocaleString('en-US');
  const parts = [text('## ' + i('pc_paw', '🐾') + ' ' + (locale === 'en' ? 'Your Community Profile' : ui(locale, 'profile'))), text(`<@${userId}>`)];
  if (progress === null) parts.push(text(`${i('pc_star', '⭐')} **Community XP**\nYour saved progress is unavailable right now. Try My Profile or **/rank** again shortly.`));
  else {
    const filled = Math.floor(progress.levelProgressPercent / 10);
    const bar = '▰'.repeat(filled) + '▱'.repeat(10 - filled);
    parts.push(text(`${i('pc_star', '⭐')} **${locale === 'en' ? 'Community Progress' : term(locale, 'profileXp')}**\n**Level ${progress.level}** · **${number(progress.xp)} XP**\n${bar}\n`
      + (progress.nextLevel === null ? 'Maximum level reached — all seven level milestones earned.'
        : `${number(progress.xpToNextLevel)} XP until **Level ${progress.nextLevel}** · ${progress.levelProgressPercent}% of this level completed.`)),
    text(`${i('pc_trophy', '🏆')} **Earned milestone:** ${progress.earnedMilestone === null ? 'None yet' : `Level ${progress.earnedMilestone}`}\n`
      + (progress.nextMilestone === null ? 'Every community level milestone is complete.'
        : `**Next role milestone:** Level ${progress.nextMilestone} · ${number(progress.xpToNextMilestone)} XP to go.`)
      + (progress.roleUpdatePending ? '\n⏳ A level role update is waiting to finish. Your XP is already saved.' : '')));
  }
  parts.push(sep());
  const byKey = new Map((roles || []).map(role => [role.key, role]));
  const roleLine = (row, alwaysStatus = false) => {
    const spec = ROLE_SPECS.find(item => item.key === row.key);
    const prefix = i(spec.icon, spec.fallback) + ' **';
    if (row.state === 'not-configured') return prefix + spec.name + '** — not set up yet';
    if (row.state === 'missing') return prefix + spec.name + '** — no longer available';
    return prefix + safeRoleName(row.name) + '**'
      + (alwaysStatus || row.state === 'not-held' ? (row.state === 'held' ? ' · Held' : ' · Not currently held') : '')
      + (row.name !== spec.name ? ` (renamed from ${spec.name})` : row.changed ? ' (configuration changed)' : '');
  };
  parts.push(text(`${i('pc_book', '📖')} **${locale === 'en' ? 'Community Badge & Rules' : term(locale, 'profileBadge')}**\n`
    + (roles === null ? 'Current badge status is unavailable.' : roleLine(byKey.get('member'), true))
    + '\n**Rules acknowledgement:** ' + (rulesReadAt === null ? 'Not marked as read yet.' : `<t:${Math.floor(rulesReadAt / 1000)}:D>`)));
  if (roles === null) parts.push(text(`${i('pc_bell', '🔔')} **${locale === 'en' ? 'Current Community Roles' : term(locale, 'profileRoles')}**\nYour current roles could not be verified. Try again shortly.`));
  else {
    const group = (keys, empty) => {
      const current = keys.map(key => byKey.get(key)).filter(role => role.state !== 'not-held' || role.changed);
      return current.length ? current.map(role => roleLine(role)).join('\n') : empty;
    };
    parts.push(text(`${i('pc_bell', '🔔')} **Current Notification Roles**\n`
      + group(['updates', 'giveaways', 'playtests', 'events'], 'No notification roles currently held.')),
    text(`${i('pc_cracker', '🖥️')} **Current Platform Roles**\n`
      + group(['pc', 'mobile', 'console'], 'No platform roles currently held.')));
  }
  if (pending) {
    const choice = SELECTABLE.filter(spec => pending.selection.includes(spec.key)).map(spec => spec.name).join(' · ') || 'None — opt out of notification and platform roles';
    parts.push(sep(), text(`${i('pc_refresh', '🔄')} **Saved Change Pending**\n`
      + (pending.kind === 'rules' ? 'Your rule acknowledgement is saved and waiting for the Community Member badge.'
        : '**Your requested selection:** ' + choice)
      + '\nThis saved change will retry automatically. The roles above show your current membership.'));
  }
  if (roles?.some(role => role.changed || role.state === 'missing')) parts.push(text('-# Ask the team to check changed or missing roles before changing your selection.'));
  parts.push(sep(), text(`-# Earn 15 XP per eligible message in ${channel(channels, 'general')} or ${channel(channels, 'media')}, at most once per minute. Discord levels are separate from in-game progress.\nUse **Choose Roles** in ${channel(channels, 'welcome')} to update your preferences.`));
  return message(parts, true);
}
function buildServerGuide({ channels = {}, emojiIds = {}, locale = 'en' } = {}) {
  if (locale !== 'en') return buildLocalizedInfo('guide', { channels, locale });
  const i = (name, fallback) => icon(emojiIds, name, fallback);
  return message([
    text('## ' + i('pc_scroll', '📜') + ' Find Your Way'),
    text(`${i('pc_paw', '🐾')} **Start Here**\n`
      + `📖 1. Read **Server Rules** in ${channel(channels, 'rules')}. The same panel contains useful links, perks and community information.\n`
      + `✅ 2. In ${channel(channels, 'welcome')}, press **I've Read the Rules** for your **Community Member** badge.\n`
      + '🎛️ 3. Use **Choose Roles** to select notification and platform roles. Select every role you want to keep, or none to opt out.\n'
      + '🏆 4. Open **My Profile** for your saved XP, current roles and any pending change. Use **/rank** and **/leaderboard** to follow community progress.'),
    sep(),
    text(`${i('pc_bell', '🔔')} **News & game status** — ${channel(channels, 'announcements')} · ${channel(channels, 'updates')}\n`
      + `${i('pc_chat', '💬')} **Community** — ${channel(channels, 'general')} · ${channel(channels, 'media')} · ${channel(channels, 'hangout')}\n`
      + `${i('pc_gift', '🎁')} **Giveaways & game codes** — ${channel(channels, 'giveaways')} · ${channel(channels, 'codes')}\n`
      + `${i('pc_sparkles', '✨')} **Ideas & voting** — ${channel(channels, 'suggestions')}`),
    sep(),
    text(`${i('pc_ticket', '🎟️')} **Need a Hand?**\n`
      + `In ${channel(channels, 'support')}, find **Pet Crackers Support Desk** and choose **General Help**, **Player Report**, **Appeal** or **Partnership**. Return to an open request with **My Ticket**.\n\n`
      + `For a game bug, use **Report a Bug** in ${channel(channels, 'bug-reports')}. Add up to three evidence files in the form, then use **My Report** to return to your private report.`),
    text(`${i('pc_crown', '👑')} **Want to Help Build Pet Crackers?**\n`
      + `The separate **Join the Pet Crackers Team** panel is also in ${channel(channels, 'support')}. Choose **Apply for Tester** or **Apply as Creator**, then use **My Applications** to follow your application. Game access and rewards are announced separately.`),
    sep(), text('🌟 **Community levels**\nChat in general or media to earn 15 XP at most once per minute. These levels are separate from in-game progress.\n\n🛡️ **Safety**\nStaff never need your password or bot token. The marked do-not-interact channel is reserved for security checks.'),
  ], true);
}
function buildIconGuide(emojiIds = {}) {
  const groups = [
    [['pc_paw', '🐾', 'Paw'], ['pc_heart', '💜', 'Heart'], ['pc_star', '⭐', 'Star'], ['pc_sparkles', '✨', 'Sparkles'], ['pc_cracker', '🍪', 'Cracker']],
    [['pc_gift', '🎁', 'Gift'], ['pc_gem', '💎', 'Gem'], ['pc_coin', '🪙', 'Coin'], ['pc_crown', '👑', 'Crown'], ['pc_trophy', '🏆', 'Trophy']],
    [['pc_potion', '🧪', 'Potion'], ['pc_boost', '🚀', 'Boost'], ['pc_luck', '🍀', 'Luck'], ['pc_ticket', '🎟️', 'Ticket'], ['pc_key', '🔑', 'Key']],
    [['pc_shield', '🛡️', 'Shield'], ['pc_lock', '🔒', 'Lock'], ['pc_bell', '🔔', 'Bell'], ['pc_book', '📖', 'Book'], ['pc_scroll', '📜', 'Scroll']],
    [['pc_mail', '✉️', 'Mail'], ['pc_chat', '💬', 'Chat'], ['pc_check', '✅', 'Check'], ['pc_alert', '⚠️', 'Alert'], ['pc_refresh', '🔄', 'Refresh']],
    [['pc_verified', '🔵', 'Verified'], ['pc_roblox_plus', '➕', 'Roblox Plus'], ['pc_code', '💻', 'Code'], ['pc_yes', '✅', 'Yes'], ['pc_no', '❌', 'No']],
    [['pc_maybe', '❔', 'Maybe'], ['pc_gold_signet', '💍', 'Gold Signet'], ['pc_crown_band', '💍', 'Crown Band'], ['pc_idle_pet', '😴', 'Idle Pet'], ['pc_dev_console', '⌨️', 'Dev Console']],
    [['pc_discord_invite', '🐾', 'Discord Invite']],
  ];
  return message([
    text('## ' + icon(emojiIds, 'pc_heart', '💜') + ' A Little More Pet Crackers'),
    text(groups.map(group => group.map(([key, fallback, name]) => icon(emojiIds, key, fallback) + ' **' + name + '**').join(' · ')).join('\n\n')),
    sep(), text('-# Find the matching pc_ icons in the server emoji picker. Unicode symbols are shown whenever a custom icon is not currently available.'),
  ], true);
}

module.exports = { HUB_VERSION, HUB_IDS, ROLE_SPECS, SELECTABLE, buildMemberHub, buildRolePicker, buildMemberStatus, buildMemberProfile, buildServerGuide, buildIconGuide };

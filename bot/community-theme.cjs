'use strict';

const path = require('node:path');
const { readJson, object, snowflake } = require('./community-core.cjs');
const { MediaGalleryBuilder, MediaGalleryItemBuilder, SectionBuilder, TextDisplayBuilder, ThumbnailBuilder } = require('discord.js');
const manifest = require('./emoji-manifest.json');
const extraManifest = require('./emoji-expansion-manifest.json');
const presenceManifest = require('./emoji-presence-manifest.json');
const extraNames = new Set(extraManifest.emojis.map(item => item.name));
const specs = new Map([...manifest.emojis, ...extraManifest.emojis, ...presenceManifest.emojis].map(item => [item.name, item]));
const BANNERS = Object.freeze({
  'member-hub': ['member-hub.webp', 'Pet Crackers Member Hub'],
  'support': ['support.webp', 'Pet Crackers Support Desk'],
  'applications': ['applications.webp', 'Pet Crackers Applications'],
  'suggestions': ['suggestions.webp', 'Pet Crackers Suggestions'],
  'game-status': ['game-status.webp', 'Pet Crackers Game Status'],
  'server-health': ['server-health.webp', 'Pet Crackers Server Health'],
  'server-safety': ['server-safety.webp', 'Pet Crackers Server Safety'],
  'codes': ['codes.webp', 'Pet Crackers Codes'],
  'giveaways': ['giveaways.webp', 'Pet Crackers Giveaways'],
  'levels': ['levels.webp', 'Pet Crackers Level Perks'],
  'boosters': ['boosters.webp', 'Pet Crackers Booster Perks'],
  'rules': ['rules.webp', 'Pet Crackers Server Rules'],
  'welcome': ['welcome.webp', 'Pet Crackers Welcome'],
  'warning': ['warning.webp', 'Pet Crackers Warning'],
  'links': ['links.webp', 'Pet Crackers Official Links'],
  'creator': ['creator.webp', 'Pet Crackers Content Creator'],
  'bug-reports': ['bug-reports.webp', 'Pet Crackers Bug Reports'],
  'announcements': ['announcements.webp', 'Pet Crackers Announcements'],
  'profile': ['profile.webp', 'Pet Crackers Profile'],
  'leaderboard': ['leaderboard.webp', 'Pet Crackers Leaderboard'],
  'playtest': ['playtest.webp', 'Pet Crackers Playtester'],
  'icon-pack': ['icon-pack.webp', 'Pet Crackers Icon Pack'],
  general: ['general.webp', 'Pet Crackers General Chat'],
  media: ['media.webp', 'Pet Crackers Media Gallery'],
  updates: ['updates.webp', 'Pet Crackers Game Updates'],
});

// Decorative banners use fixed, versioned project assets. All headings,
// instructions and controls remain native components when an image cannot load.
function brandedBanner(name) {
  if (typeof name !== 'string' || !Object.hasOwn(BANNERS, name)) throw new TypeError('Unknown Pet Crackers banner.');
  const [filename, description] = BANNERS[name];
  return new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder()
    .setURL('https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/panels/community-red-2/' + filename)
    .setDescription(description));
}
function brandedPanelHeader(title, description, bannerName) {
  // Decorative artwork is archived, not rendered in current panels.
  if (typeof bannerName !== 'string' || !Object.hasOwn(BANNERS, bannerName)) throw new TypeError('Unknown Pet Crackers banner.');
  return [new TextDisplayBuilder().setContent(title), new TextDisplayBuilder().setContent(description)];
}

// Optional custom artwork must never block a usable interaction. Only the
// imported, exact-name, unrestricted current guild emoji is used; all other
// cases retain the explicit Unicode fallback supplied by the content builder.
async function readEmojiIds(dataDir, guild) {
  const result = {};
  // Each durable pack is independent: an absent or corrupt optional pack
  // cannot erase valid icon bindings from the other pack.
  for (const [filename, pack] of [
    ['emoji-import.json', manifest], ['emoji-import-extra.json', extraManifest],
    ['emoji-import-presence.json', presenceManifest],
  ]) {
    let state;
    try { state = await readJson(path.join(dataDir, filename), 32768); }
    catch { continue; }
    if (!state || state.schema !== 1 || state.version !== pack.version ||
        state.guildId !== guild.id || !object(state.items)) continue;
    const allowed = new Map(pack.emojis.map(spec => [spec.name, spec]));
    for (const [name, item] of Object.entries(state.items)) {
      const spec = allowed.get(name);
      if (!spec || !object(item) || !snowflake(item.id) || item.sha256 !== spec.sha256) continue;
      const current = guild.emojis?.cache?.get(item.id);
      if (!current || current.name !== name || current.available === false || current.animated || current.managed ||
          (current.guild?.id && current.guild.id !== guild.id) || current.roles?.cache?.size ||
          (current._roles !== undefined && (!Array.isArray(current._roles) || current._roles.length))) continue;
      result[name] = item.id;
    }
  }
  // Verified replacement is authoritative only after its durable completion.
  try {
    const refresh = await readJson(path.join(dataDir, 'emoji-verified-refresh.json'), 32768);
    if (refresh?.schema === 1 && refresh.version === 'pet-crackers-verified-refresh-1' &&
        refresh.guildId === guild.id && refresh.stage === 'complete' && snowflake(refresh.newId)) {
      const current = guild.emojis?.cache?.get(refresh.newId);
      if (current && current.name === 'pc_verified' && current.available !== false &&
          !current.animated && !current.managed && current.guild?.id === guild.id &&
          !current.roles?.cache?.size && (!Array.isArray(current._roles) || !current._roles.length))
        result.pc_verified = refresh.newId;
      else delete result.pc_verified;
    }
  } catch { delete result.pc_verified; }
  return result;
}
function icon(emojiIds, name, fallback) {
  return specs.has(name) && snowflake(emojiIds?.[name]) ? `<:${name}:${emojiIds[name]}>` : fallback;
}
function emoji(emojiIds, name, fallback) {
  return specs.has(name) && snowflake(emojiIds?.[name])
    ? { id: emojiIds[name], name, animated: false } : { name: fallback };
}
function brandedHeader(title, description, assetName) {
  if (!specs.has(assetName)) throw new TypeError('Unknown Pet Crackers icon.');
  return new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(title), new TextDisplayBuilder().setContent(description))
    .setThumbnailAccessory(new ThumbnailBuilder()
      .setURL('https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/emotes/' +
        (assetName === 'pc_verified' ? 'pet-crackers-verified-1/' : assetName === 'pc_discord_invite' ? 'pet-crackers-status-1/' : extraNames.has(assetName) ? 'pet-crackers-icons-2/' : 'pet-crackers-icons-1/') + assetName + '.webp')
      .setDescription('Pet Crackers ' + assetName.slice(3).replaceAll('_', ' ') + ' icon'));
}

module.exports = { readEmojiIds, icon, emoji, brandedHeader, brandedBanner, brandedPanelHeader };

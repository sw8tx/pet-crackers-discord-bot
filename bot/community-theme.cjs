'use strict';

const path = require('node:path');
const { readJson, object, snowflake } = require('./community-core.cjs');
const { SectionBuilder, TextDisplayBuilder, ThumbnailBuilder } = require('discord.js');
const manifest = require('./emoji-manifest.json');
const specs = new Map(manifest.emojis.map(item => [item.name, item]));

// Optional custom artwork must never block a usable interaction. Only the
// imported, exact-name, unrestricted current guild emoji is used; all other
// cases retain the explicit Unicode fallback supplied by the content builder.
async function readEmojiIds(dataDir, guild) {
  try {
    const state = await readJson(path.join(dataDir, 'emoji-import.json'), 32768);
    if (!state || state.schema !== 1 || state.version !== manifest.version ||
        state.guildId !== guild.id || !object(state.items)) return {};
    const result = {};
    for (const [name, item] of Object.entries(state.items)) {
      const spec = specs.get(name);
      if (!spec || !object(item) || !snowflake(item.id) || item.sha256 !== spec.sha256) continue;
      const current = guild.emojis?.cache?.get(item.id);
      if (!current || current.name !== name || current.available === false || current.animated || current.managed ||
          (current.guild?.id && current.guild.id !== guild.id) || current.roles?.cache?.size ||
          // GuildEmojiRoleManager filters its public cache to known roles. A
          // restricted but uncached role still prevents universal icon use.
          (current._roles !== undefined && (!Array.isArray(current._roles) || current._roles.length))) continue;
      result[name] = item.id;
    }
    return result;
  } catch { return {}; }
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
      .setURL('https://raw.githubusercontent.com/sw8tx/pet-crackers-discord-bot/main/assets/emotes/pet-crackers-icons-1/' + assetName + '.webp')
      .setDescription('Pet Crackers ' + assetName.slice(3).replaceAll('_', ' ') + ' icon'));
}

module.exports = { readEmojiIds, icon, emoji, brandedHeader };

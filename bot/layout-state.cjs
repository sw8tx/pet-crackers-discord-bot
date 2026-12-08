'use strict';

// One root binding contract for setup and every feature consuming its IDs.
// This module performs no filesystem or Discord work and never repairs state.
const { ChannelType } = require('discord.js');

const LAYOUT_VERSION = 'pet-crackers-layout-1';
const LAYOUT = [
  { key: 'start', name: 'Start Here', channels: [
    { key: 'welcome', name: '👋・welcome', type: ChannelType.GuildText, readOnly: true, topic: 'Welcome to Pet Crackers. Your starting point for the game and its community.' },
    { key: 'rules', name: '📜・rules', type: ChannelType.GuildText, readOnly: true, topic: 'Community rules and guidelines for the Pet Crackers server.' },
    { key: 'announcements', name: '📢・announcements', type: ChannelType.GuildText, readOnly: true, topic: 'Official Pet Crackers news and important announcements.' },
    { key: 'updates', name: '🛠️・updates', type: ChannelType.GuildText, readOnly: true, topic: 'Game updates, patch notes, fixes, and previews of what is next.' },
  ] },
  { key: 'game', name: 'Pet Crackers', channels: [
    { key: 'giveaways', name: '🎁・giveaways', type: ChannelType.GuildText, readOnly: true, topic: 'Official community giveaways, prizes, and entry details.' },
    { key: 'codes', name: '🎟️・codes', type: ChannelType.GuildText, readOnly: true, topic: 'Official Pet Crackers reward codes and redemption information.' },
    { key: 'suggestions', name: '💡・suggestions', type: ChannelType.GuildText, topic: 'Share ideas for pets, worlds, features, and improvements.' },
  ] },
  { key: 'community', name: 'Community', channels: [
    { key: 'general', name: '💬・general', type: ChannelType.GuildText, topic: 'Chat with the Pet Crackers community and share your progress.' },
    { key: 'media', name: '📸・media', type: ChannelType.GuildText, topic: 'Pet Crackers screenshots, clips, fan art, and your best moments.' },
    { key: 'hangout', name: '🔊・hangout', type: ChannelType.GuildVoice },
  ] },
  { key: 'support', name: 'Support', channels: [
    { key: 'bug-reports', name: '🐛・bug-reports', type: ChannelType.GuildText, topic: 'Report bugs with steps to reproduce the issue and a screenshot when possible.' },
    { key: 'support', name: '🎫・support', type: ChannelType.GuildText, topic: 'Ask the Pet Crackers team for help. This is a public support channel.' },
  ] },
];
const CATEGORY_SPECS = new Map(LAYOUT.map(category => [category.key, category]));
const CHANNEL_SPECS = new Map(LAYOUT.flatMap(category => category.channels.map(spec => [spec.key, { ...spec, categoryKey: category.key }])));

function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function snowflake(value) { return typeof value === 'string' && /^[0-9]{16,22}$/.test(value); }
function invalid() { return Object.assign(new Error('STATE_INVALID'), { code: 'STATE_INVALID' }); }
function validIds(value, specs) {
  return object(value) && Object.entries(value).every(([key, id]) => specs.has(key) && snowflake(id));
}
function validateLayoutState(state) {
  if (!object(state) || state.schema !== 1 || !snowflake(state.guildId) ||
      !validIds(state.categoryIds, CATEGORY_SPECS) || !validIds(state.channelIds, CHANNEL_SPECS) ||
      (state.completedVersion !== null && state.completedVersion !== LAYOUT_VERSION)) throw invalid();
  const ids = [...Object.values(state.categoryIds), ...Object.values(state.channelIds)];
  if (new Set(ids).size !== ids.length || (state.completedVersion &&
      (Object.keys(state.categoryIds).length !== CATEGORY_SPECS.size ||
       Object.keys(state.channelIds).length !== CHANNEL_SPECS.size))) throw invalid();
  const pending = state.pendingCreate;
  if (pending !== undefined && pending !== null) {
    if (!object(pending) || state.completedVersion || !['category', 'channel'].includes(pending.kind) ||
        typeof pending.key !== 'string') throw invalid();
    if (pending.kind === 'category') {
      if (!CATEGORY_SPECS.has(pending.key) || pending.parentId !== null || state.categoryIds[pending.key]) throw invalid();
    } else {
      const spec = CHANNEL_SPECS.get(pending.key);
      if (!spec || !snowflake(pending.parentId) || state.channelIds[pending.key] ||
          state.categoryIds[spec.categoryKey] !== pending.parentId) throw invalid();
    }
  }
  return state;
}

module.exports = { LAYOUT_VERSION, LAYOUT, validateLayoutState };

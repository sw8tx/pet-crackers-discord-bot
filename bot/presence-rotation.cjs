'use strict';

// Two alternating client activities: 8 seconds gameplay, 4 seconds invite.
// Discord's bot activity protocol can omit custom emoji; keep a Unicode
// fallback in the text while using the exact guild-bound custom ID if present.
const { ActivityType } = require('discord.js');
const { dataDirectory, loadLayout } = require('./community-core.cjs');
const { readEmojiIds } = require('./community-theme.cjs');

const PLAY_MS = 8000;
const INVITE_MS = 4000;
const NAME = 'pc_discord_invite';
const running = new WeakMap();

function activity(kind, emojiId) {
  if (kind === 'playing') return { name: 'Custom Status', type: ActivityType.Custom,
    state: '🐾 Playing Pet Crackers' };
  const entry = { name: 'Custom Status', type: ActivityType.Custom, state: '🐾 .gg/petcrackers' };
  if (typeof emojiId === 'string' && /^[0-9]{16,22}$/.test(emojiId))
    entry.emoji = { name: NAME, id: emojiId, animated: false };
  return entry;
}
function startPresenceRotation(client, options = {}) {
  if (!client || !client.user || typeof client.user.setPresence !== 'function') return () => {};
  if (running.has(client)) return running.get(client).stop;
  const schedule = options.schedule || setTimeout;
  const clear = options.clear || clearTimeout;
  const dataDir = dataDirectory(options);
  const state = { stopped: false, timer: null, phase: 'playing', updating: false, stop: null };
  function alive() { return !state.stopped && typeof client.isReady === 'function' && client.isReady(); }
  async function apply(phase) {
    if (!alive()) return;
    let emojiId;
    if (phase === 'invite') {
      try {
        const { guild } = await loadLayout(client, dataDir);
        const icons = await readEmojiIds(dataDir, guild);
        emojiId = icons[NAME];
      } catch {
        // The text remains readable while emoji upload/layout is pending.
      }
    }
    if (!alive()) return;
    try { client.user.setPresence({ status: 'online', activities: [activity(phase, emojiId)] }); }
    catch { /* Do not break normal bot functions on gateway presence errors. */ }
  }
  async function tick() {
    if (!alive() || state.updating) return;
    state.updating = true;
    const phase = state.phase;
    try { await apply(phase); }
    finally {
      state.updating = false;
      if (!alive()) return;
      state.phase = phase === 'playing' ? 'invite' : 'playing';
      state.timer = schedule(() => { void tick(); }, phase === 'playing' ? PLAY_MS : INVITE_MS);
      state.timer?.unref?.();
    }
  }
  state.stop = () => {
    state.stopped = true;
    if (state.timer !== null) clear(state.timer);
    running.delete(client);
  };
  running.set(client, state);
  void tick();
  return state.stop;
}
function stopPresenceRotation(client) { running.get(client)?.stop(); }
module.exports = { PLAY_MS, INVITE_MS, NAME, activity, startPresenceRotation, stopPresenceRotation };

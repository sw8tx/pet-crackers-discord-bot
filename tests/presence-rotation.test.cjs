'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ActivityType } = require('../bot/node_modules/discord.js');
const { PLAY_MS, INVITE_MS, activity, startPresenceRotation, stopPresenceRotation } = require('../bot/presence-rotation.cjs');

const flush = () => new Promise(resolve => setImmediate(resolve));
test('the 8s playing and 4s invite custom statuses rotate and stop cleanly', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pc-presence-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const calls = [], timers = [];
  const client = { user: { setPresence: value => { calls.push(value); } }, isReady: () => true };
  const schedule = (fn, delay) => { const task = { fn, delay, cancelled: false, unref() {} }; timers.push(task); return task; };
  const clear = task => { task.cancelled = true; };
  const stop = startPresenceRotation(client, { dataDir: dir, schedule, clear });
  await flush();
  assert.equal(PLAY_MS, 8000);
  assert.equal(INVITE_MS, 4000);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].activities[0].state, '🐾 Playing Pet Crackers');
  assert.equal(timers[0].delay, 8000);
  timers[0].fn();
  // The invite phase loads the optional guild-bound emoji from disk, so
  // allow asynchronous filesystem completion before inspecting the timer.
  for (let attempt = 0; attempt < 20 && calls.length < 2; attempt++)
    await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(calls.length, 2);
  assert.equal(calls[1].activities[0].type, ActivityType.Custom);
  assert.equal(calls[1].activities[0].state, '🐾 .gg/petcrackers');
  assert.equal(timers[1].delay, 4000);
  timers[1].fn(); await flush();
  assert.equal(calls[2].activities[0].state, '🐾 Playing Pet Crackers');
  assert.equal(timers[2].delay, 8000);
  assert.equal(startPresenceRotation(client, { schedule }), stop, 'no second timer');
  stopPresenceRotation(client);
  assert.equal(timers[2].cancelled, true);
});
test('invite custom emoji is scoped to the current guild ID and otherwise uses readable fallback', () => {
  const value = activity('invite', '800000000000000005');
  assert.deepEqual(value.emoji, { name: 'pc_discord_invite', id: '800000000000000005', animated: false });
  assert.equal(activity('invite', 'invalid').emoji, undefined);
  assert.equal(activity('playing').emoji, undefined);
});

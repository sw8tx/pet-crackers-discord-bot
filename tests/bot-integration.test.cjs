'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { Events, GatewayIntentBits, ActivityType, Status, MessageFlags } = require('../bot/node_modules/discord.js');
const { isGatewayReady } = require('../bot/gateway-state.cjs');

// Execute the actual entry point in a fresh process-shaped VM. Only external
// modules, timers and process I/O are replaced; its real event handlers run.
const entrypoint = fs.readFileSync(path.join(__dirname, '../bot/index.cjs'), 'utf8');
const MODULES = {
  './moderation.cjs': ['provisionModeration', 'handlePurgeInteraction', 'auditInteraction'],
  './banner-cleanup.cjs': ['cleanupPanelBanners'],
  './server-layout.cjs': ['provisionServerLayout'],
  './emoji-import.cjs': ['provisionEmojis'],
  './verified-refresh.cjs': ['refreshVerifiedEmoji'],
  './level-roles.cjs': ['provisionLevelRoles'],
  './community-panel.cjs': ['provisionCommunityPanel', 'handlePanelInteraction'],
  './languages.cjs': ['provisionLanguages', 'handleLanguageInteraction'],
  './bug-reports.cjs': ['provisionBugReports', 'handleBugReportInteraction'],
  './applications.cjs': ['provisionApplications', 'handleApplicationInteraction'],
  './repost-support-portal.cjs': ['repostSupportPortal'],
  './support-panel-rescue.cjs': ['rescueSupportPanel'],
  './roblox-vip.cjs': [],
  './presence-rotation.cjs': ['startPresenceRotation', 'stopPresenceRotation'],
  './suggestions.cjs': ['provisionSuggestions', 'handleSuggestionInteraction'],
  './leveling.cjs': ['provisionLeveling', 'handleXpMessage', 'handleLevelInteraction', 'initializeFreshXpAfterCloudMove'],
  './member-hub.cjs': ['provisionMemberHub', 'handleMemberHubInteraction'],
  './game-stats.cjs': ['provisionGameStats', 'handleGameStatsInteraction'],
  './giveaways.cjs': ['provisionGiveaways', 'handleGiveawayInteraction'],
  './server-guard.cjs': ['provisionServerGuard', 'handleGuardMessage', 'handleGuardInteraction'],
  './support-desk.cjs': ['provisionSupportDesk', 'handleSupportInteraction', 'handleSupportAiMention'],
  './server-health.cjs': ['provisionServerHealth', 'handleServerHealthInteraction'],
  './game-codes.cjs': ['provisionGameCodes', 'handleGameCodeInteraction'],
};
const NEW_FEATURES = ['provisionLanguages', 'provisionMemberHub', 'provisionGameStats', 'provisionGiveaways', 'provisionServerGuard', 'provisionSupportDesk', 'provisionServerHealth', 'provisionGameCodes'];
const flush = () => new Promise(resolve => setImmediate(resolve));
function latch() { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; }

function harness(overrides = {}) {
  const trace = []; const calls = []; const logs = []; const intervals = new Map(); const timeouts = new Map();
  const required = []; const startupExit = Symbol('startup exit'); let loading = true;
  const clock = { wall: Date.parse('2026-12-07T22:00:00Z'), monotonic: 0 };
  let client;
  const process = new EventEmitter();
  process.env = { DISCORD_BOT_TOKEN: 'synthetic.test.token', ...overrides.environment };
  process.connected = true;
  process.send = (message, callback) => { trace.push({ event: 'ipc', type: message.type }); callback?.(); };
  process.exit = code => { trace.push({ event: 'exit', code }); if (loading) throw startupExit; };
  class Client extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.ready = false; client = this;
      this.user = { id: '300000000000000001', tag: 'SyntheticBot#0000' }; this.guilds = { cache: new Map([['100000000000000001', {}]]) };
      this.ws = { shards: new Map([[0, { id: 0, status: Status.Ready }]]) };
    }
    isReady() { return this.ready; }
    async login(token) { assert.equal(token, process.env.DISCORD_BOT_TOKEN); trace.push({ event: 'login' }); }
    async destroy() { this.ready = false; trace.push({ event: 'destroy' }); await overrides.destroy?.(); }
  }
  const modules = Object.fromEntries(Object.entries(MODULES).map(([id, names]) => [id, Object.fromEntries(names.map(name => [name, async (...args) => {
    calls.push({ name, args }); trace.push({ event: 'call', name });
    if (overrides[name]) return overrides[name](...args);
    if (name === 'cleanupPanelBanners') return { status: 'complete', total: 12, completed: 12, edited: 0 };
    return name.startsWith('provision') || name === 'refreshVerifiedEmoji' || name === 'repostSupportPortal' || name === 'rescueSupportPanel' ? { status: 'complete' } : true;
  }]))]));
  let nextTimer = 0;
  function timer(target, callback, delay) {
    const handle = { id: ++nextTimer, callback, delay, unref() { this.unreferenced = true; return this; } };
    target.set(handle.id, handle); return handle;
  }
  const context = vm.createContext({ process, console: { log: value => logs.push(String(value)), error: value => logs.push(String(value)) },
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [clock.wall])); }
      static now() { return clock.wall; }
    },
    require(id) {
      required.push(id);
      if (id === 'discord.js') return { Client, Events, GatewayIntentBits, ActivityType, MessageFlags };
      if (id === 'node:perf_hooks') return { performance: { now: () => clock.monotonic } };
      if (id === './gateway-state.cjs') return { isGatewayReady };
      if (id === './migration-mode.cjs') return require('../bot/migration-mode.cjs');
      if (modules[id]) {
        assert.notEqual(overrides.forbidFeatures, true, 'Migration mode must never load ' + id);
        return modules[id];
      }
      throw new Error('Unmocked entrypoint dependency: ' + id);
    },
    setInterval: (callback, delay) => timer(intervals, callback, delay), clearInterval: handle => intervals.delete(handle.id),
    setTimeout: (callback, delay) => timer(timeouts, callback, delay), clearTimeout: handle => timeouts.delete(handle.id),
  });
  try { new vm.Script(entrypoint, { filename: 'bot/index.cjs' }).runInContext(context, { timeout: 1000 }); }
  catch (error) { if (error !== startupExit) throw error; }
  finally { loading = false; }
  return { client, process, trace, calls, logs, intervals, timeouts, clock, required,
    count: name => calls.filter(call => call.name === name).length,
    ready() { client.ready = true; client.emit(Events.ClientReady, client); },
    fire(handle) { if (intervals.has(handle.id)) { handle.callback(); return true; } return false; },
    firePeriod(delay) { for (const handle of [...intervals.values()]) if (handle.delay === delay) handle.callback(); },
  };
}

test('real entrypoint sends bot-ready before any slow provisioning; new feature jobs start independently', async () => {
  const blockedLayout = latch(); const blockedFeatures = latch();
  const overrides = Object.fromEntries(Object.values(MODULES).flat().filter(name => name.startsWith('provision'))
    .map(name => [name, () => name === 'provisionServerLayout' ? blockedLayout.promise : blockedFeatures.promise]));
  const env = harness(overrides);
  assert.equal(env.calls.length, 0); env.ready();
  const readyIndex = env.trace.findIndex(item => item.event === 'ipc' && item.type === 'bot-ready');
  const layoutIndex = env.trace.findIndex(item => item.name === 'provisionServerLayout');
  assert.ok(readyIndex >= 0 && readyIndex < layoutIndex);
  assert.equal(env.count('provisionServerLayout'), 1);
  assert.ok(NEW_FEATURES.every(name => env.count(name) === 0));
  blockedLayout.release({ status: 'complete' }); await flush();
  for (const name of NEW_FEATURES) assert.equal(env.count(name), 1, name);
  assert.ok(env.trace.filter(item => item.event === 'call').every(item => env.trace.indexOf(item) > readyIndex));
  env.firePeriod(60000); await flush();
  for (const name of NEW_FEATURES) assert.equal(env.count(name), 1, name + ' must not overlap a pending call');
  blockedFeatures.release({ status: 'complete' }); await flush();
});

test('entrypoint preserves standard intents, disabled blind REST retries and the requested status', () => {
  const env = harness();
  assert.deepEqual([...env.client.options.intents].sort((a, b) => a - b),
    [GatewayIntentBits.Guilds, GatewayIntentBits.GuildExpressions, GatewayIntentBits.GuildMessages]
      .sort((a, b) => a - b));
  assert.equal(env.client.options.rest.retries, 0);
  assert.equal(env.client.options.presence.status, 'online');
  assert.equal(env.client.options.presence.activities[0].state, '🐾 Playing Pet Crackers');
});

test('GuildMembers gateway intent is explicitly opt-in to avoid unconfigured 4014 disconnects', () => {
  const enabled = harness({ environment: { PET_CRACKERS_VIP_MEMBERS_INTENT: 'enabled' } });
  assert.ok([...enabled.client.options.intents].includes(GatewayIntentBits.GuildMembers));
  const disabled = harness({ environment: { PET_CRACKERS_VIP_MEMBERS_INTENT: 'false' } });
  assert.equal([...disabled.client.options.intents].includes(GatewayIntentBits.GuildMembers), false);
});

test('actual InteractionCreate dispatch routes every feature and slash command to exactly one correct handler', async () => {
  const env = harness();
  const cases = [
    [{ customId: 'pc:bugs:report' }, 'handleBugReportInteraction'],
    [{ customId: 'pc:apply:tester' }, 'handleApplicationInteraction'],
    [{ customId: 'pc:suggest:submit' }, 'handleSuggestionInteraction'],
    [{ customId: 'pc:member:verify' }, 'handleMemberHubInteraction'],
    [{ customId: 'pc:stats:refresh' }, 'handleGameStatsInteraction'],
    [{ customId: 'pc:giveaway:join:synthetic' }, 'handleGiveawayInteraction'],
    [{ customId: 'pc:guard:dismiss:synthetic' }, 'handleGuardInteraction'],
    [{ customId: 'pc:support:area' }, 'handleSupportInteraction'],
    [{ customId: 'pc:codes:active' }, 'handleGameCodeInteraction'],
    [{ customId: 'pc:health:refresh' }, 'handleServerHealthInteraction'],
    [{ isChatInputCommand: () => true, commandName: 'server-status' }, 'handleServerHealthInteraction'],
    [{ isChatInputCommand: () => true, commandName: 'purge' }, 'handlePurgeInteraction'],
    [{ isChatInputCommand: () => true, commandName: 'language-set' }, 'handleLanguageInteraction'],
    [{ customId: 'pc:lang:open' }, 'handleLanguageInteraction'],
    [{ customId: 'pc:lang:select' }, 'handleLanguageInteraction'],
    [{ isChatInputCommand: () => true, commandName: 'rank' }, 'handleLevelInteraction'],
    [{ isChatInputCommand: () => true, commandName: 'leaderboard' }, 'handleLevelInteraction'],
    [{ customId: 'pc:rules' }, 'handlePanelInteraction'],
  ];
  for (const [interaction, handler] of cases) {
    const before = env.calls.length; env.client.emit(Events.InteractionCreate, interaction); await flush();
    const dispatched = env.calls.slice(before); assert.equal(dispatched.length, 1, handler);
    assert.equal(dispatched[0].name, handler); assert.equal(dispatched[0].args[0], interaction);
  }
});

test('a failed routed interaction is contained and never logs its private content or error object', async () => {
  const secret = 'private-request-and-secret-token';
  const env = harness({ handleSupportInteraction: async () => { throw new Error(secret); } });
  env.client.emit(Events.InteractionCreate, { customId: 'pc:support:area', content: secret }); await flush();
  assert.equal(env.count('handleSupportInteraction'), 1); assert.equal(env.count('handlePanelInteraction'), 0);
  assert.ok(env.logs.some(value => value.includes('Interaktion'))); assert.ok(env.logs.every(value => !value.includes(secret)));
});

test('MessageCreate runs guard and XP independently, even when guard stays pending and XP rejects', async () => {
  const blockedGuard = latch(); const env = harness({ handleGuardMessage: () => blockedGuard.promise,
    handleXpMessage: async () => { throw new Error('private-error-must-not-be-logged'); } });
  const message = { id: '400000000000000001', get content() { throw new Error('Entrypoint must not inspect message content'); } };
  env.client.emit(Events.MessageCreate, message); assert.equal(env.calls.length, 0);
  env.client.ready = true; env.client.emit(Events.MessageCreate, message);
  assert.equal(env.count('handleGuardMessage'), 1); assert.equal(env.count('handleXpMessage'), 1);
  for (const call of env.calls) assert.equal(call.args[0], message);
  await flush(); env.client.emit(Events.MessageCreate, message); await flush();
  assert.equal(env.count('handleXpMessage'), 2); assert.equal(env.logs.filter(value => value.includes('XP-Verarbeitung')).length, 1);
  assert.ok(env.logs.every(value => !value.includes('private-error')));
  blockedGuard.release(); await flush();
});

test('guard rejection does not suppress XP and the periodic retry continues completed features', async () => {
  const env = harness({ handleGuardMessage: async () => { throw new Error('private-guard-error'); } });
  env.ready(); await flush();
  for (const name of NEW_FEATURES) assert.equal(env.count(name), 1, name);
  env.client.emit(Events.MessageCreate, { id: '400000000000000001' }); await flush();
  assert.equal(env.count('handleXpMessage'), 1); assert.equal(env.count('handleGuardMessage'), 1);
  assert.ok(env.logs.every(value => !value.includes('private-guard-error')));
  env.firePeriod(60000); await flush();
  for (const name of NEW_FEATURES) assert.equal(env.count(name), 2, name + ' must reconcile even after setup is complete');
});

test('bot-stop clears all periodic jobs including new community retry and destroys the client exactly once', async () => {
  const env = harness(); env.ready(); await flush();
  const timers = [...env.intervals.values()]; assert.ok(timers.some(handle => handle.delay === 60000));
  const counts = Object.fromEntries(NEW_FEATURES.map(name => [name, env.count(name)]));
  env.process.emit('message', { type: 'bot-stop' }); assert.equal(env.intervals.size, 0);
  const stopDeadline = [...env.timeouts.values()].find(handle => handle.delay === 5000); assert.ok(stopDeadline?.unreferenced);
  for (const timer of timers) assert.equal(env.fire(timer), false);
  env.client.emit(Events.MessageCreate, { id: '400000000000000001' });
  assert.equal(env.count('handleGuardMessage'), 0); assert.equal(env.count('handleXpMessage'), 0);
  await flush(); env.process.emit('message', { type: 'bot-stop' }); env.process.emit('SIGTERM'); await flush();
  assert.equal(env.trace.filter(item => item.event === 'destroy').length, 1);
  assert.deepEqual(env.trace.filter(item => item.event === 'exit').map(item => item.code), [0]);
  for (const name of NEW_FEATURES) assert.equal(env.count(name), counts[name]);
  assert.equal(env.timeouts.has(stopDeadline.id), false);
});

test('late ready and interaction events after bot-stop do not restart work or report a new ready state', async () => {
  const destroying = latch(); const env = harness({ destroy: () => destroying.promise }); env.ready(); await flush();
  const readyBefore = env.trace.filter(item => item.event === 'ipc' && item.type === 'bot-ready').length;
  env.process.emit('message', { type: 'bot-stop' });
  env.client.emit(Events.InteractionCreate, { customId: 'pc:support:area' });
  env.client.emit(Events.ClientReady, env.client); env.client.emit(Events.ShardResume); await flush();
  assert.equal(env.count('handleSupportInteraction'), 0);
  assert.equal(env.trace.filter(item => item.event === 'ipc' && item.type === 'bot-ready').length, readyBefore);
  destroying.release(); await flush();
});

test('shutdown finishes admitted interaction persistence before disconnecting and refuses new work', async () => {
  const persistence = latch(); let persisted = false;
  const env = harness({ handleSupportInteraction: async () => { await persistence.promise; persisted = true; },
    destroy: () => { assert.equal(persisted, true); } });
  env.client.emit(Events.InteractionCreate, { customId: 'pc:support:area' });
  assert.equal(env.count('handleSupportInteraction'), 1);
  env.process.emit('message', { type: 'bot-stop' }); await flush();
  assert.equal(env.trace.some(item => item.event === 'destroy' || item.event === 'exit'), false);
  env.client.emit(Events.InteractionCreate, { customId: 'pc:support:area' });
  assert.equal(env.count('handleSupportInteraction'), 1);
  persistence.release(); await flush();
  assert.equal(env.trace.filter(item => item.event === 'destroy').length, 1);
  assert.deepEqual(env.trace.filter(item => item.event === 'exit').map(item => item.code), [0]);
});

test('loss of the launcher IPC connection drains admitted work and stops the orphaned bot', async () => {
  const persistence = latch(); let persisted = false;
  const env = harness({ handleSupportInteraction: async () => { await persistence.promise; persisted = true; },
    destroy: () => { assert.equal(persisted, true); } });
  env.ready(); await flush();
  env.client.emit(Events.InteractionCreate, { customId: 'pc:support:area' });
  env.process.connected = false;
  env.process.emit('disconnect'); await flush();

  assert.equal(env.intervals.size, 0, 'An orphan must not continue periodic Discord work.');
  env.client.emit(Events.InteractionCreate, { customId: 'pc:support:area' });
  env.client.emit(Events.MessageCreate, { id: '400000000000000001' });
  assert.equal(env.count('handleSupportInteraction'), 1);
  assert.equal(env.count('handleXpMessage'), 0);
  assert.equal(env.trace.some(item => item.event === 'destroy' || item.event === 'exit'), false);
  persistence.release(); await flush();
  assert.equal(env.trace.filter(item => item.event === 'destroy').length, 1);
  assert.deepEqual(env.trace.filter(item => item.event === 'exit').map(item => item.code), [0]);
});

test('shutdown drains independent provisioning and message work, including a rejected task', async () => {
  const provisioning = latch(); const messageWork = latch();
  const env = harness({ provisionGameStats: () => provisioning.promise,
    handleXpMessage: async () => { await messageWork.promise; throw new Error('private-failed-write'); } });
  env.ready(); await flush();
  env.client.emit(Events.MessageCreate, { id: '400000000000000001' });
  env.process.emit('SIGTERM'); await flush();
  assert.equal(env.trace.some(item => item.event === 'exit'), false);
  provisioning.release({ status: 'complete' }); await flush();
  assert.equal(env.trace.some(item => item.event === 'exit'), false);
  messageWork.release(); await flush();
  assert.deepEqual(env.trace.filter(item => item.event === 'exit').map(item => item.code), [0]);
  assert.ok(env.logs.every(value => !value.includes('private-failed-write')));
});

test('shutdown deadline remains bounded below the installed launcher grace period and exits once', async () => {
  const blocked = latch(); const env = harness({ handleSupportInteraction: () => blocked.promise });
  env.client.emit(Events.InteractionCreate, { customId: 'pc:support:area' });
  env.process.emit('SIGTERM'); await flush();
  const deadline = [...env.timeouts.values()].find(handle => handle.delay === 5000);
  assert.ok(deadline); assert.ok(deadline.delay < 7000);
  deadline.callback();
  assert.deepEqual(env.trace.filter(item => item.event === 'exit').map(item => item.code), [0]);
  blocked.release(); await flush();
  assert.deepEqual(env.trace.filter(item => item.event === 'exit').map(item => item.code), [0]);
});

test('a failed Discord destroy is contained without raw errors or duplicate process exit', async () => {
  const env = harness({ destroy: async () => { throw new Error('private-destroy-error'); } });
  env.process.emit('SIGTERM'); await flush();
  assert.deepEqual(env.trace.filter(item => item.event === 'exit').map(item => item.code), [0]);
  assert.ok(env.logs.every(value => !value.includes('private-destroy-error')));
  assert.equal(env.timeouts.size, 0);
});

test('a forward system-clock correction does not prematurely restart a reconnecting client', async () => {
  const env = harness(); env.ready(); await flush();
  env.client.ready = false; env.client.emit(Events.ShardDisconnect);
  env.clock.wall += 24 * 60 * 60 * 1000; env.clock.monotonic += 1000;
  env.firePeriod(15000); await flush();
  assert.equal(env.trace.some(item => item.event === 'exit'), false);
  assert.equal(env.trace.filter(item => item.type === 'bot-offline').length, 1);
});

test('a backward system-clock correction cannot indefinitely suppress the disconnected watchdog', async () => {
  const env = harness(); env.ready(); await flush();
  env.client.ready = false; env.client.emit(Events.ShardDisconnect);
  env.clock.wall -= 24 * 60 * 60 * 1000; env.clock.monotonic += 180001;
  env.firePeriod(15000); await flush();
  assert.deepEqual(env.trace.filter(item => item.event === 'exit').map(item => item.code), [1]);
});

test('safe error-log throttling recovers with elapsed time even when wall-clock time moves backwards', async () => {
  const env = harness({ handleXpMessage: async () => { throw new Error('private-error'); } });
  env.client.ready = true;
  env.client.emit(Events.MessageCreate, { id: '400000000000000001' }); await flush();
  assert.equal(env.logs.filter(value => value.includes('XP-Verarbeitung')).length, 1);
  env.clock.wall -= 24 * 60 * 60 * 1000; env.clock.monotonic += 60001;
  env.client.emit(Events.MessageCreate, { id: '400000000000000002' }); await flush();
  assert.equal(env.logs.filter(value => value.includes('XP-Verarbeitung')).length, 2);
  assert.ok(env.logs.every(value => !value.includes('private-error')));
});

test('partial shard ready or resume events cannot postpone the watchdog while the whole client remains unready', async () => {
  for (const event of [Events.ShardReady, Events.ShardResume]) {
    const env = harness();
    env.clock.monotonic = 120000;
    env.client.emit(event);
    env.firePeriod(15000);
    env.clock.monotonic = 180001;
    env.client.emit(event);
    env.firePeriod(15000);
    await flush();
    assert.deepEqual(env.trace.filter(item => item.event === 'exit').map(item => item.code), [1], event);
    assert.equal(env.trace.some(item => item.type === 'bot-ready'), false, event);
  }
});

test('the watchdog observes real recovery even if a resume notification was missed and never restarts a ready client', async () => {
  const env = harness();
  env.ready(); await flush();
  env.client.ready = false;
  env.client.emit(Events.ShardDisconnect);
  env.clock.monotonic += 180001;
  env.client.ready = true;
  const readyBefore = env.trace.filter(item => item.type === 'bot-ready').length;
  env.firePeriod(15000); await flush();
  assert.equal(env.trace.some(item => item.event === 'exit'), false);
  assert.equal(env.trace.filter(item => item.type === 'bot-ready').length, readyBefore + 1);
  env.firePeriod(15000); await flush();
  assert.equal(env.trace.filter(item => item.type === 'bot-ready').length, readyBefore + 1, 'One recovery notification, not one per tick.');
});

test('a still-initialized SDK manager and one ready shard cannot hide another reconnecting shard', async () => {
  const env = harness();
  env.ready(); await flush();
  env.client.ws.shards.set(1, { id: 1, status: Status.Connecting });
  assert.equal(env.client.isReady(), true, 'The pinned SDK manager can remain initialized during a reconnect.');
  env.client.emit(Events.ShardReconnecting, 1);
  env.clock.monotonic = 179999;
  env.client.emit(Events.ShardReady, 0);
  env.firePeriod(15000);
  env.clock.monotonic = 180001;
  env.firePeriod(15000); await flush();
  assert.deepEqual(env.trace.filter(item => item.event === 'exit').map(item => item.code), [1]);
  assert.equal(env.trace.filter(item => item.type === 'bot-ready').length, 1, 'Only the original full connection was ready.');
});

function pendingHarness(overrides = {}) {
  return harness({ environment: { PET_CRACKERS_MIGRATION_MODE: 'pending' }, forbidFeatures: true, ...overrides });
}
function pendingInteraction(env, overrides = {}) {
  const responses = [];
  return { responses, value: {
    id: '400000000000000001', guildId: '100000000000000001', applicationId: env.client.user.id,
    customId: 'pc:support:area', isMessageComponent: () => true,
    message: { author: { id: env.client.user.id } }, reply: async payload => { responses.push(payload); },
    ...overrides,
  } };
}

test('unset and empty migration mode preserve normal routing and provisioning', async () => {
  for (const environment of [{}, { PET_CRACKERS_MIGRATION_MODE: '' }]) {
    const env = harness({ environment });
    assert.ok(Object.keys(MODULES).every(id => env.required.includes(id)));
    assert.equal(env.required.includes('./migration-mode.cjs'), false);
    env.ready(); await flush();
    assert.equal(env.count('provisionServerLayout'), 1);
    for (const name of NEW_FEATURES) assert.equal(env.count(name), 1, name);
    env.client.emit(Events.InteractionCreate, { customId: 'pc:panel:rules' }); await flush();
    assert.equal(env.count('handlePanelInteraction'), 1);
    env.process.emit('SIGTERM'); await flush();
  }
});

test('every nonempty migration-mode typo exits before SDK construction, feature imports or login', () => {
  for (const mode of ['normal', '0', 'false', 'Pending', 'pending ', ' pending', '\n', 'private-config-value']) {
    const env = harness({ environment: { PET_CRACKERS_MIGRATION_MODE: mode }, forbidFeatures: true });
    assert.deepEqual(env.trace.filter(item => item.event === 'exit').map(item => item.code), [78], JSON.stringify(mode));
    assert.equal(env.client, undefined);
    assert.equal(env.required.length, 0);
    assert.equal(env.intervals.size, 0);
    assert.equal(env.calls.length, 0);
    assert.equal(env.trace.some(item => item.event === 'login'), false);
    assert.ok(env.logs.some(message => message.includes('MIGRATION_MODE_INVALID')));
    assert.ok(env.logs.every(message => !message.includes('private-config-value')));
  }
});

test('pending migration logs into the real entrypoint with unchanged presence and readiness but never loads server features', async () => {
  const env = pendingHarness();
  assert.equal(env.trace.filter(item => item.event === 'login').length, 1);
  assert.deepEqual([...env.client.options.intents].sort((a, b) => a - b),
    [GatewayIntentBits.Guilds, GatewayIntentBits.GuildExpressions, GatewayIntentBits.GuildMessages]
      .sort((a, b) => a - b));
  assert.equal(env.client.options.rest.retries, 0);
  assert.equal(env.client.options.presence.activities[0].state, '🐾 Playing Pet Crackers');
  assert.equal(env.client.options.presence.status, 'online');
  assert.deepEqual([...env.intervals.values()].map(item => item.delay), [15000]);
  assert.equal(env.trace.some(item => item.type === 'bot-ready'), false);
  env.ready(); await flush();
  assert.equal(env.trace.filter(item => item.type === 'bot-ready').length, 1);
  assert.equal(env.calls.length, 0);
  assert.ok(env.required.includes('./migration-mode.cjs'));
  assert.ok(env.required.every(id => !Object.hasOwn(MODULES, id)));
  env.firePeriod(60000); env.firePeriod(15000); await flush();
  assert.equal(env.calls.length, 0, 'No setup, recovery, migration or periodic feature writes.');
  env.client.emit(Events.MessageCreate, { get content() { assert.fail('Message content must not be inspected.'); } });
  await flush();
  assert.equal(env.count('handleXpMessage'), 0);
  assert.equal(env.count('handleGuardMessage'), 0);
  env.process.emit('SIGTERM'); await flush();
  assert.equal(env.intervals.size, 0);
  assert.deepEqual(env.trace.filter(item => item.event === 'exit').map(item => item.code), [0]);
});

test('pending entrypoint gives private notices for old buttons and modals without accessing private input', async () => {
  const env = pendingHarness(); env.ready(); await flush();
  for (const [id, modal] of [['400000000000000001', false], ['400000000000000002', true]]) {
    const interaction = pendingInteraction(env, {
      id, customId: modal ? 'pc:bugs:submit:existing-form' : 'pc:panel:rules',
      isMessageComponent: () => !modal, isModalSubmit: () => modal,
    });
    for (const key of ['fields', 'components', 'options', 'member']) {
      Object.defineProperty(interaction.value, key, { get() { assert.fail('Private input accessed: ' + key); } });
    }
    env.client.emit(Events.InteractionCreate, interaction.value); await flush();
    assert.equal(interaction.responses.length, 1);
    assert.equal(interaction.responses[0].flags, MessageFlags.Ephemeral);
    assert.match(interaction.responses[0].content, /not processed/i);
    assert.equal(env.calls.length, 0);
  }
  env.process.emit('SIGTERM'); await flush();
});

test('pending notices remain tracked during shutdown and no new notices are admitted after stop', async () => {
  for (const stopEvent of ['message', 'SIGTERM', 'disconnect']) {
    const pending = latch(); let acknowledged = false;
    const env = pendingHarness({ destroy: () => { assert.equal(acknowledged, true); } });
    env.ready(); await flush();
    let replies = 0;
    const interaction = pendingInteraction(env, { reply: async () => { replies++; await pending.promise; acknowledged = true; } });
    env.client.emit(Events.InteractionCreate, interaction.value);
    assert.equal(replies, 1);
    env.process.emit(stopEvent, { type: 'bot-stop' }); await flush();
    assert.equal(env.intervals.size, 0);
    assert.equal(env.trace.some(item => item.event === 'destroy' || item.event === 'exit'), false);
    const late = pendingInteraction(env, { id: '400000000000000002' });
    env.client.emit(Events.InteractionCreate, late.value);
    env.client.emit(Events.ClientReady, env.client);
    env.client.emit(Events.ShardResume); await flush();
    assert.equal(late.responses.length, 0);
    assert.equal(env.trace.filter(item => item.type === 'bot-ready').length, 1);
    pending.release(); await flush();
    assert.equal(env.trace.filter(item => item.event === 'destroy').length, 1);
    assert.deepEqual(env.trace.filter(item => item.event === 'exit').map(item => item.code), [0]);
    assert.equal(env.calls.length, 0);
  }
});

test('an uncertain pending reply is never retried and only the fixed entrypoint error reaches logs', async () => {
  const env = pendingHarness(); let replies = 0;
  const interaction = pendingInteraction(env, { reply: async () => { replies++; throw new Error('private-modal-and-token-error'); } });
  env.client.emit(Events.InteractionCreate, interaction.value); await flush();
  env.client.emit(Events.InteractionCreate, interaction.value); await flush();
  assert.equal(replies, 1);
  assert.ok(env.logs.some(message => message.includes('Interaktion konnte nicht verarbeitet werden.')));
  assert.ok(env.logs.every(message => !message.includes('private-modal-and-token-error')));
  assert.equal(env.calls.length, 0);
  env.process.emit('SIGTERM'); await flush();
});

test('a stuck pending acknowledgement cannot exceed the existing five-second shutdown deadline', async () => {
  const pending = latch();
  const env = pendingHarness();
  const item = pendingInteraction(env, { reply: () => pending.promise });
  env.client.emit(Events.InteractionCreate, item.value);
  env.process.emit('message', { type: 'bot-stop' }); await flush();
  assert.equal(env.trace.some(event => event.event === 'exit'), false);
  const deadline = [...env.timeouts.values()].find(timer => timer.delay === 5000);
  assert.ok(deadline?.unreferenced);
  deadline.callback();
  assert.deepEqual(env.trace.filter(event => event.event === 'exit').map(event => event.code), [0]);
  pending.release(); await flush();
  assert.deepEqual(env.trace.filter(event => event.event === 'exit').map(event => event.code), [0]);
  assert.equal(env.calls.length, 0);
});

test('pending migration preserves monotonic watchdog recovery and its disconnected restart', async () => {
  const env = pendingHarness(); env.ready(); await flush();
  env.client.ws.shards.set(1, { id: 1, status: Status.Connecting });
  env.client.emit(Events.ShardReconnecting, 1);
  assert.equal(env.trace.filter(item => item.type === 'bot-offline').length, 1);
  env.clock.wall += 24 * 60 * 60 * 1000; env.clock.monotonic += 1000;
  env.client.emit(Events.ShardReady, 0); env.firePeriod(15000); await flush();
  assert.equal(env.trace.filter(item => item.type === 'bot-ready').length, 1);
  assert.equal(env.trace.some(item => item.event === 'exit'), false);
  env.client.ws.shards.get(1).status = Status.Ready;
  env.firePeriod(15000); await flush();
  assert.equal(env.trace.filter(item => item.type === 'bot-ready').length, 2);
  env.firePeriod(15000);
  assert.equal(env.trace.filter(item => item.type === 'bot-ready').length, 2);
  env.client.ready = false; env.client.emit(Events.ShardDisconnect);
  env.clock.wall -= 2 * 24 * 60 * 60 * 1000; env.clock.monotonic += 180001;
  env.firePeriod(15000); await flush();
  assert.deepEqual(env.trace.filter(item => item.event === 'exit').map(item => item.code), [1]);
  assert.equal(env.calls.length, 0);
});

const recoveryId = 'c0ffee1234567890abcdef12';
const recoveryEnvironment = expiresAt => ({ PET_CRACKERS_XP_RECOVERY_REQUEST: JSON.stringify({
  id: recoveryId, expiresAt: expiresAt || '2026-12-07T22:10:00.000Z',
}) });

test('one authorized XP recovery is tracked after readiness and does not delay other systems', async () => {
  const pending = latch(); let options;
  const env = harness({ environment: recoveryEnvironment(), initializeFreshXpAfterCloudMove: async (client, value) => {
    options = value; value.assertCanCommit(); return pending.promise;
  } });
  env.ready(); await flush();
  assert.equal(env.count('initializeFreshXpAfterCloudMove'), 1);
  assert.equal(env.count('provisionLeveling'), 0);
  assert.ok(NEW_FEATURES.every(name => env.count(name) === 1));
  const readyAt = env.trace.findIndex(item => item.type === 'bot-ready');
  assert.ok(readyAt < env.trace.findIndex(item => item.name === 'initializeFreshXpAfterCloudMove'));
  assert.equal(options.recoveryId, recoveryId);
  env.firePeriod(60000); await flush();
  assert.equal(env.count('initializeFreshXpAfterCloudMove'), 1, 'The same XP job cannot overlap.');
  pending.release({ status: 'initialized' }); await flush();
  assert.equal(env.count('provisionLeveling'), 1);
  env.firePeriod(60000); await flush();
  assert.equal(env.count('initializeFreshXpAfterCloudMove'), 1, 'An accepted attempt is not requested twice in one process.');
  assert.equal(env.count('provisionLeveling'), 2);
});

test('absent, invalid, expired or unbounded recovery configuration never initializes XP', async () => {
  const invalid = [undefined, '', '{', '[]', '{}',
    JSON.stringify({ id: recoveryId, expiresAt: '2026-12-07T22:10:00.000Z', extra: true }),
    JSON.stringify({ id: 'foreign-value', expiresAt: '2026-12-07T22:10:00.000Z' }),
    JSON.stringify({ id: recoveryId, expiresAt: '2026-12-07T22:00:00.000Z' }),
    JSON.stringify({ id: recoveryId, expiresAt: '2026-12-07T22:15:00.001Z' }),
    JSON.stringify({ id: recoveryId, expiresAt: '2026-12-07T22:10:00+00:00' }), ' '.repeat(513)];
  for (const raw of invalid) {
    const env = harness({ environment: { PET_CRACKERS_XP_RECOVERY_REQUEST: raw } });
    env.ready(); await flush();
    assert.equal(env.count('initializeFreshXpAfterCloudMove'), 0);
    assert.equal(env.count('provisionLeveling'), 1, 'Ordinary validation stays active.');
  }
  const pending = pendingHarness({ environment: { ...recoveryEnvironment(), PET_CRACKERS_MIGRATION_MODE: 'pending' } });
  pending.ready(); await flush();
  assert.equal(pending.calls.length, 0, 'Migration mode must not import or attempt recovery.');
});

test('XP recovery rechecks wall and monotonic expiry after slow work without changing normal provisioning', async () => {
  for (const elapsed of ['wall', 'monotonic']) {
    const pending = latch(); let options;
    const env = harness({ environment: recoveryEnvironment(), initializeFreshXpAfterCloudMove: async (client, value) => {
      options = value; await pending.promise; value.assertCanCommit(); return { status: 'initialized' };
    } });
    env.ready(); await flush();
    if (elapsed === 'wall') env.clock.wall += 600001;
    else { env.clock.wall -= 86400000; env.clock.monotonic += 600001; }
    assert.throws(() => options.assertCanCommit(), /XP_RECOVERY_NOT_ACTIVE/);
    pending.release(); await flush();
    assert.equal(env.count('provisionLeveling'), 1);
    env.firePeriod(60000); await flush();
    assert.equal(env.count('initializeFreshXpAfterCloudMove'), 1, 'Expired requests cannot be revived by later ticks.');
    assert.ok(env.logs.some(value => value.includes('Startanfrage abgelaufen')));
  }
});

test('a failed XP recovery keeps normal state checks and sanitizes its error on bounded retry', async () => {
  const env = harness({ environment: recoveryEnvironment(), initializeFreshXpAfterCloudMove: async () => {
    throw new Error('private-state-and-credential-example');
  } });
  env.ready(); await flush();
  assert.equal(env.count('initializeFreshXpAfterCloudMove'), 1);
  assert.equal(env.count('provisionLeveling'), 1);
  env.firePeriod(60000); await flush();
  assert.equal(env.count('initializeFreshXpAfterCloudMove'), 2);
  assert.equal(env.count('provisionLeveling'), 2);
  assert.ok(env.logs.every(value => !value.includes('private-state-and-credential-example')));
  assert.equal(env.logs.filter(value => value.includes('Startpruefung wartet')).length, 1);
});

test('shutdown invalidates pending XP initialization and drains it before destroying Discord', async () => {
  const pending = latch(); let options;
  const env = harness({ environment: recoveryEnvironment(), initializeFreshXpAfterCloudMove: async (client, value) => {
    options = value; await pending.promise; value.assertCanCommit(); return { status: 'initialized' };
  } });
  env.ready(); await flush();
  env.process.emit('SIGTERM'); await flush();
  assert.throws(() => options.assertCanCommit(), /XP_RECOVERY_NOT_ACTIVE/);
  assert.equal(env.trace.some(value => value.event === 'destroy'), false);
  pending.release(); await flush();
  assert.equal(env.count('provisionLeveling'), 0);
  assert.equal(env.trace.filter(value => value.event === 'destroy').length, 1);
  assert.deepEqual(env.trace.filter(value => value.event === 'exit').map(value => value.code), [0]);
});

test('banner cleanup starts after readiness, retries pending work and stops once complete', async () => {
  let runs = 0;
  const env = harness({ cleanupPanelBanners: async (_client, options) => {
    options.assertCanEdit();
    runs++;
    return { status: runs === 1 ? 'pending' : 'complete', total: 12, completed: runs === 1 ? 11 : 12, edited: 1 };
  } });
  assert.equal(env.count('cleanupPanelBanners'), 0);
  env.ready(); await flush();
  assert.equal(env.count('cleanupPanelBanners'), 1);
  env.firePeriod(60000); await flush();
  assert.equal(env.count('cleanupPanelBanners'), 2);
  env.firePeriod(60000); await flush();
  assert.equal(env.count('cleanupPanelBanners'), 2);
});

test('automatic moderation runs after readiness and on the 15-second gateway watchdog', async () => {
  const env = harness(); env.ready(); await flush();
  assert.equal(env.count('provisionModeration'), 1);
  env.firePeriod(15000); await flush();
  assert.equal(env.count('provisionModeration'), 2);
  env.client.emit(Events.MessageCreate, { id: '400000000000000001' }); await flush();
  assert.equal(env.calls.find(call => call.name === 'handleGuardMessage').args[1].autoModeration, true);
});

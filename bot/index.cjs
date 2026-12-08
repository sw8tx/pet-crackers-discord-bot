'use strict';

// Official bot login and the requested community setup.
const token = (process.env.DISCORD_BOT_TOKEN || '').trim();
if (!token || /\s/.test(token)) {
  console.error('DISCORD_BOT_TOKEN fehlt oder ist ungueltig.');
  process.exit(78);
}

const { Client, Events, GatewayIntentBits, ActivityType } = require('discord.js');
const { performance } = require('node:perf_hooks');
const { isGatewayReady } = require('./gateway-state.cjs');
const { provisionServerLayout } = require('./server-layout.cjs');
const { provisionEmojis } = require('./emoji-import.cjs');
const { provisionLevelRoles } = require('./level-roles.cjs');
const { provisionCommunityPanel, handlePanelInteraction } = require('./community-panel.cjs');
const { provisionBugReports, handleBugReportInteraction } = require('./bug-reports.cjs');
const { provisionApplications, handleApplicationInteraction } = require('./applications.cjs');
const { provisionSuggestions, handleSuggestionInteraction } = require('./suggestions.cjs');
const { provisionLeveling, handleXpMessage, handleLevelInteraction } = require('./leveling.cjs');
const { provisionMemberHub, handleMemberHubInteraction } = require('./member-hub.cjs');
const { provisionGameStats, handleGameStatsInteraction } = require('./game-stats.cjs');
const { provisionGiveaways, handleGiveawayInteraction } = require('./giveaways.cjs');
const { provisionServerGuard, handleGuardMessage, handleGuardInteraction } = require('./server-guard.cjs');
const { provisionSupportDesk, handleSupportInteraction } = require('./support-desk.cjs');
const { provisionServerHealth, handleServerHealthInteraction } = require('./server-health.cjs');
const { provisionGameCodes, handleGameCodeInteraction } = require('./game-codes.cjs');
const client = new Client({
  // XP uses message metadata only. All three intents are standard; neither
  // Message Content nor Guild Members needs enabling in the Developer Portal.
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildExpressions, GatewayIntentBits.GuildMessages],
  // A lost POST response is reconciled from Discord before our next attempt.
  rest: { retries: 0 },
  presence: {
    status: 'online',
    activities: [{
      name: 'Custom Status',
      type: ActivityType.Custom,
      state: '🐾 Playing Pet Crackers',
    }],
  },
});
// Reconnect deadlines measure elapsed time. Windows clock synchronisation
// must neither trigger an immediate restart nor postpone one indefinitely.
let offlineSince = performance.now();
let stopping = false;
// Every admitted task stays visible until its persisted work has completed.
// Stop admits no new jobs, then drains these within the launcher's grace period.
const activeWork = new Set();
async function trackWork(work) {
  // Invoke immediately so modal ACKs and per-record queue reservations keep
  // the event order; the async boundary still contains synchronous failures.
  const task = (async () => work())();
  activeWork.add(task);
  try { return await task; }
  finally { activeWork.delete(task); }
}
let layoutBusy = false;
let layoutComplete = false;
let emojisBusy = false;
let emojisComplete = false;
let rolesBusy = false;
let rolesComplete = false;
let rolesStatus = null;
let panelBusy = false;
let panelStatus = null;
let bugsBusy = false;
let bugsStatus = null;
const communityJobs = new Map();
let lastXpErrorAt = -Infinity;
let lastGuardErrorAt = -Infinity;

async function setupCommunityFeature(key, label, provision) {
  if (stopping || communityJobs.get(key)?.busy || !client.isReady()) return;
  const job = communityJobs.get(key) || { busy: false, status: null };
  communityJobs.set(key, job);
  job.busy = true;
  try {
    const result = await trackWork(() => provision(client));
    const status = result.status === 'complete' ? 'complete' : result.code || 'pending';
    if (status !== job.status || result.created || result.updated) {
      log(status === 'complete' ? label + ' bereit.' : label + ' wartet: ' + status);
      job.status = status;
    }
  } catch {
    if (job.status !== 'retry') log(label + ' wird spaeter erneut versucht.');
    job.status = 'retry';
  } finally { job.busy = false; }
}
const setupApplications = () => setupCommunityFeature('applications', 'Tester- und Creator-Bewerbungen', provisionApplications);
const setupSuggestions = () => setupCommunityFeature('suggestions', 'Vorschlaege und Abstimmungen', provisionSuggestions);
const setupLeveling = () => setupCommunityFeature('leveling', 'XP und Level-Rollen', provisionLeveling);
const setupMemberHub = () => setupCommunityFeature('member-hub', 'Willkommen und Rollenwahl', provisionMemberHub);
const setupGameStats = () => setupCommunityFeature('game-stats', 'Roblox-Spielstatistiken', provisionGameStats);
const setupGiveaways = () => setupCommunityFeature('giveaways', 'Giveaway-System', provisionGiveaways);
const setupGuard = () => setupCommunityFeature('server-guard', 'Honeypot und Server-Schutz', provisionServerGuard);
const setupSupport = () => setupCommunityFeature('support-desk', 'Private Support-Tickets', provisionSupportDesk);
const setupHealth = () => setupCommunityFeature('server-health', 'Server-Diagnose', provisionServerHealth);
const setupCodes = () => setupCommunityFeature('game-codes', 'Spielcode-Verwaltung', provisionGameCodes);

async function setupBugReports() {
  if (stopping || bugsBusy || !client.isReady()) return;
  bugsBusy = true;
  try {
    const result = await trackWork(() => provisionBugReports(client));
    const status = result.status === 'complete' ? 'complete' : result.code;
    if (status !== bugsStatus || result.created || result.updated) {
      log(status === 'complete' ? 'Bug-Report-Panel und Tickets bereit.' : 'Bug-Reports warten: ' + status);
      bugsStatus = status;
    }
  } catch {
    if (bugsStatus !== 'retry') log('Bug-Reports werden spaeter erneut versucht.');
    bugsStatus = 'retry';
  } finally { bugsBusy = false; }
}

async function setupLevelRoles() {
  if (stopping || rolesBusy || rolesComplete || !client.isReady()) return;
  rolesBusy = true;
  try {
    const result = await trackWork(() => provisionLevelRoles(client));
    rolesComplete = result.status === 'complete';
    const status = rolesComplete ? 'complete' : result.code;
    if (status !== rolesStatus) {
      log(rolesComplete ? 'Sieben Level-Rollen bereit.' : 'Level-Rollen warten: ' + status);
      rolesStatus = status;
    }
  } catch {
    if (rolesStatus !== 'retry') log('Level-Rollen werden spaeter erneut versucht.');
    rolesStatus = 'retry';
  } finally { rolesBusy = false; }
}

async function setupPanel() {
  if (stopping || panelBusy || !client.isReady()) return;
  panelBusy = true;
  try {
    const result = await trackWork(() => provisionCommunityPanel(client));
    const status = result.status === 'complete' ? 'complete' : result.code;
    if (status !== panelStatus || result.created || result.updated) {
      log(status === 'complete' ? 'Community-Panel bereit.' : 'Community-Panel wartet: ' + status);
      panelStatus = status;
    }
  } catch {
    if (panelStatus !== 'retry') log('Community-Panel wird spaeter erneut versucht.');
    panelStatus = 'retry';
  } finally { panelBusy = false; }
}

async function setupEmojis() {
  if (stopping || emojisBusy || emojisComplete || !client.isReady()) return;
  emojisBusy = true;
  try {
    const result = await trackWork(() => provisionEmojis(client));
    emojisComplete = result.status === 'complete';
    log(emojisComplete ? 'Pet-Crackers-Emojis importiert.' : 'Emoji-Import wartet: ' + result.code);
  } catch {
    log('Emoji-Import wird spaeter erneut versucht.');
  } finally {
    emojisBusy = false;
    if (!stopping) void setupPanel();
  }
}

async function setupLayout() {
  if (stopping || layoutBusy || layoutComplete || !client.isReady()) return;
  layoutBusy = true;
  try {
    const result = await trackWork(() => provisionServerLayout(client));
    layoutComplete = result.status === 'complete';
    log(layoutComplete ? 'Server-Kanaele eingerichtet.' : 'Server-Einrichtung wartet: ' + result.code);
  } catch {
    log('Server-Einrichtung wird spaeter erneut versucht.');
  } finally { layoutBusy = false; }
}

function online() {
  if (stopping || !isGatewayReady(client)) return false;
  const recovered = offlineSince !== null;
  offlineSince = null;
  return recovered;
}
function report(type) {
  if (process.send && process.connected) {
    try { process.send({ type }, () => {}); } catch { /* Launcher already stopped. */ }
  }
}
function offline() {
  if (stopping) return;
  if (offlineSince === null) {
    offlineSince = performance.now();
    report('bot-offline');
  }
}
function log(message) { console.log(`[${new Date().toISOString()}] ${message}`); }
function stop(code) {
  if (stopping) return;
  stopping = true;
  clearInterval(watchdog);
  clearInterval(layoutRetry);
  clearInterval(emojiRetry);
  clearInterval(rolesRetry);
  clearInterval(panelRetry);
  clearInterval(bugsRetry);
  clearInterval(applicationsRetry);
  clearInterval(suggestionsRetry);
  clearInterval(levelingRetry);
  clearInterval(communityRetry);
  // The installed launcher allows seven seconds. Keep a five-second upper
  // bound even if Discord I/O never settles, while allowing normal writes
  // and acknowledged interactions to finish before disconnecting.
  let exited = false;
  const exit = () => {
    if (exited) return;
    exited = true;
    process.exit(code);
  };
  const deadline = setTimeout(exit, 5000);
  deadline.unref();
  Promise.allSettled([...activeWork])
    .then(() => client.destroy())
    .catch(() => { /* Do not expose raw shutdown errors. */ })
    .finally(() => { clearTimeout(deadline); exit(); });
}
client.on(Events.ClientReady, readyClient => {
  if (stopping) return;
  online();
  report('bot-ready');
  log(`ONLINE: ${readyClient.user.tag} | Server: ${readyClient.guilds.cache.size}`);
  // Readiness stays independent of provisioning and Discord's emoji rate limits.
  void setupLayout().then(() => {
    void setupPanel();
    void setupBugReports();
    void setupLevelRoles();
    void setupEmojis();
    void setupApplications();
    void setupSuggestions();
    void setupLeveling();
    void setupMemberHub();
    void setupGameStats();
    void setupGiveaways();
    void setupGuard();
    void setupSupport();
    void setupHealth();
    void setupCodes();
  });
});
client.on(Events.InteractionCreate, interaction => {
  if (stopping) return;
  void trackWork(async () => {
    if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:bugs:')) {
      await handleBugReportInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:apply:')) {
      await handleApplicationInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:suggest:')) {
      await handleSuggestionInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:member:')) {
      await handleMemberHubInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:stats:')) {
      await handleGameStatsInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:giveaway:')) {
      await handleGiveawayInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:guard:')) {
      await handleGuardInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:support:')) {
      await handleSupportInteraction(interaction);
    } else if (typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:codes:')) {
      await handleGameCodeInteraction(interaction);
    } else if ((typeof interaction.customId === 'string' && interaction.customId.startsWith('pc:health:')) ||
        (interaction.isChatInputCommand?.() && interaction.commandName === 'server-status')) {
      await handleServerHealthInteraction(interaction);
    } else if (interaction.isChatInputCommand?.() && ['rank', 'leaderboard'].includes(interaction.commandName)) {
      await handleLevelInteraction(interaction);
    } else {
      await handlePanelInteraction(interaction);
    }
  }).catch(() => {
    log('Interaktion konnte nicht verarbeitet werden.');
  });
});
client.on(Events.MessageCreate, message => {
  if (stopping || !client.isReady()) return;
  void trackWork(() => handleGuardMessage(message)).catch(() => {
    if (performance.now() - lastGuardErrorAt > 60000) {
      log('Server-Schutz prueft gespeicherte Ereignisse beim naechsten Durchlauf.');
      lastGuardErrorAt = performance.now();
    }
  });
  void trackWork(() => handleXpMessage(message)).catch(() => {
    // Never log message text, member data, or raw Discord error objects.
    if (performance.now() - lastXpErrorAt > 60000) {
      log('XP-Verarbeitung wartet; gespeicherte Rollen-Aktionen werden erneut geprueft.');
      lastXpErrorAt = performance.now();
    }
  });
});
client.on(Events.ShardReady, () => {
  if (online()) report('bot-ready');
});
client.on(Events.ShardResume, () => {
  if (stopping) return;
  if (online()) {
    report('bot-ready');
    log('Discord-Verbindung wiederhergestellt.');
  }
});
client.on(Events.ShardDisconnect, () => { offline(); log('Discord-Verbindung getrennt; Reconnect laeuft.'); });
client.on(Events.ShardReconnecting, offline);
client.on(Events.Error, () => { log('Discord-Clientfehler; Verbindung wird ueberwacht.'); });
client.on(Events.ShardError, () => { log('Gateway-Fehler; Verbindung wird ueberwacht.'); });

// discord.js versucht Reconnects selbst. Der Watchdog greift nur ein,
// wenn der Client ueber mehrere Minuten nicht wieder bereit wird.
const watchdog = setInterval(() => {
  if (isGatewayReady(client)) {
    if (online()) report('bot-ready');
    return;
  }
  offline();
  if (offlineSince !== null && performance.now() - offlineSince > 180000) {
    log('Seit ueber 3 Minuten offline. Automatischer Prozessneustart.');
    stop(1);
  }
}, 15000);
const layoutRetry = setInterval(() => { void setupLayout(); }, 60000);
const emojiRetry = setInterval(() => { void setupEmojis(); }, 60000);
const rolesRetry = setInterval(() => { void setupLevelRoles(); }, 60000);
const panelRetry = setInterval(() => { void setupPanel(); }, 60000);
const bugsRetry = setInterval(() => { void setupBugReports(); }, 60000);
const applicationsRetry = setInterval(() => { void setupApplications(); }, 60000);
const suggestionsRetry = setInterval(() => { void setupSuggestions(); }, 60000);
// Completed provisioning still reconciles interrupted role assignments.
const levelingRetry = setInterval(() => { void setupLeveling(); }, 60000);
const communityRetry = setInterval(() => {
  void setupMemberHub();
  void setupGameStats();
  void setupGiveaways();
  void setupGuard();
  void setupSupport();
  void setupHealth();
  void setupCodes();
}, 60000);
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
// An abruptly terminated launcher closes its IPC channel without sending
// bot-stop. Do not leave an orphan connected while a restarted launcher
// prepares the next child; retain the same bounded durable-work drain.
process.on('disconnect', () => stop(0));
process.on('message', message => {
  if (message && message.type === 'bot-stop') stop(0);
});

client.login(token).catch(error => {
  // Fehlerobjekte nicht ausgeben, um Zugangsdaten nicht zu protokollieren.
  const invalid = error?.code === 'TokenInvalid' || error?.code === 4004 || error?.status === 401;
  log(invalid ? 'Bot-Token ungueltig. Bitte im Developer Portal pruefen.' : 'Login fehlgeschlagen. Neustart mit Wartezeit.');
  stop(invalid ? 78 : 1);
});
